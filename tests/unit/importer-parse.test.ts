import { describe, expect, it } from "vitest";
import { guessMapping, checkMapping } from "../../src/server/importer/mapping";
import { parseCsv, MAX_ROWS } from "../../src/server/importer/parse";
import { checkDonorRow, checkGiftRow, normaliseDate, parseAmountToCents } from "../../src/server/importer/validate";

const TODAY = new Date("2026-12-26T10:00:00Z");
const bad = (r: ReturnType<typeof checkGiftRow>) => (r.ok ? [] : r.problems.map((p) => p.field));

describe("parseCsv", () => {
  it("reads quotes, commas and line breaks inside quotes, a BOM and blank lines", () => {
    const r = parseCsv('\uFEFFName,Note\r\n"Smith, Ann","said ""hi""\nthere"\r\n\r\n,,\r\nBob,ok\r\n');
    expect(r.headers).toEqual(["Name", "Note"]);
    expect(r.rows).toEqual([["Smith, Ann", 'said "hi"\nthere'], ["Bob", "ok"]]);
  });
  it("fixes short and long rows instead of failing", () => {
    expect(parseCsv("a,b\n1\n1,2,3\n").rows).toEqual([["1", ""], ["1", "2"]]);
  });
  it("refuses an empty file, a heading-only file, duplicate or blank headings and too many columns", () => {
    expect(() => parseCsv("")).toThrow();
    expect(() => parseCsv("a,b\n")).toThrow(/no data rows/);
    expect(() => parseCsv("a,A\n1,2")).toThrow(/Two columns/);
    expect(() => parseCsv("a,\n1,2")).toThrow(/heading/);
    expect(() => parseCsv(Array.from({ length: 31 }, (_, i) => `c${i}`).join(",") + "\n1")).toThrow(/columns/);
  });
  it("refuses more than 5,000 rows, more than 5 MB and binary content", () => {
    expect(() => parseCsv("a\n" + Array.from({ length: MAX_ROWS + 1 }, (_, i) => i).join("\n"))).toThrow(/too many rows/);
    expect(parseCsv("a\n" + Array.from({ length: MAX_ROWS }, (_, i) => i).join("\n")).rows).toHaveLength(MAX_ROWS);
    expect(() => parseCsv("a\n" + "x".repeat(5 * 1024 * 1024 + 1))).toThrow(/too large/);
    expect(() => parseCsv("PK\u0003\u0004\u0000\u0000binary,data\n1,2")).toThrow(/CSV text file/);
    expect(() => parseCsv('a\n"never closed')).toThrow();
    expect(() => parseCsv(undefined)).toThrow();
  });
});

describe("mapping", () => {
  it("guesses columns from common headings", () => {
    expect(guessMapping("donors", ["Full Name", "E-mail", "Phone Number", "Tags"])).toEqual({ "Full Name": "name", "E-mail": "email", "Phone Number": "phone", Tags: "tags" });
    expect(guessMapping("gifts", ["Donor Email", "Donation Amount", "Date Received", "Payment Method", "Fund", "Memo"])).toMatchObject({
      "Donor Email": "donorEmail", "Donation Amount": "amount", "Date Received": "date", "Payment Method": "method", Fund: "campaign", Memo: "note",
    });
  });
  it("needs the required fields and uses a field only once", () => {
    const h = ["a", "b", "c"];
    expect(() => checkMapping("donors", h, { a: "email" })).toThrow(/name/);
    expect(() => checkMapping("donors", h, { a: "name", b: "name" })).toThrow(/More than one/);
    expect(() => checkMapping("donors", h, { a: "name", zzz: "email" })).toThrow(/not in the file/);
    expect(() => checkMapping("donors", h, { a: "nope" })).toThrow();
    expect(() => checkMapping("gifts", h, { a: "amount", b: "date" })).toThrow(/donor/);
    expect(checkMapping("gifts", h, { a: "amount", b: "date", c: "donorName" })).toEqual({ a: "amount", b: "date", c: "donorName" });
  });
});

describe("amounts and dates", () => {
  it("reads dollars into cents", () => {
    expect(parseAmountToCents("$1,234.50")).toEqual({ cents: 123450 });
    expect(parseAmountToCents("50")).toEqual({ cents: 5000 });
    expect(parseAmountToCents("12.5")).toEqual({ cents: 1250 });
    for (const t of ["", "abc", "-5", "(5)", "1.234", "1,00", "1e3", "5 USD"]) expect("error" in parseAmountToCents(t)).toBe(true);
  });
  it("reads YYYY-MM-DD and month-first dates and flags the ambiguous ones", () => {
    expect(normaliseDate("2026-03-04")).toEqual({ iso: "2026-03-04", ambiguous: false });
    expect(normaliseDate("3/4/2026")).toEqual({ iso: "2026-03-04", ambiguous: true });
    expect(normaliseDate("12/25/2026")).toEqual({ iso: "2026-12-25", ambiguous: false });
    expect("error" in normaliseDate("25 Dec 2026")).toBe(true);
  });
});

describe("row rules", () => {
  it("donor rows: name required, email validated and lower-cased, tags split", () => {
    const ok = checkDonorRow({ name: " Ann ", email: "ANN@X.ORG", tags: "Major; board|Major" });
    expect(ok).toMatchObject({ ok: true, value: { name: "Ann", email: "ann@x.org", tags: ["major", "board"] } });
    expect(checkDonorRow({ name: "", email: "" }).ok).toBe(false);
    expect(checkDonorRow({ name: "A", email: "not-an-email" }).ok).toBe(false);
  });
  it("stores a formula-looking name exactly as typed", () => {
    expect(checkDonorRow({ name: '=HYPERLINK("http://x")' })).toMatchObject({ ok: true, value: { name: '=HYPERLINK("http://x")' } });
  });
  const g = (o: Record<string, string>) => checkGiftRow({ donorEmail: "a@x.org", amount: "50", date: "2026-12-01", ...o }, TODAY);
  it("gift rows: accepts a good row and defaults the method to other", () => {
    expect(g({})).toMatchObject({ ok: true, value: { amountCents: 5000, receivedOn: "2026-12-01", method: "other" } });
    expect(g({ method: "Check" })).toMatchObject({ ok: true, value: { method: "cheque" } });
    expect(g({ method: "Bank Transfer" })).toMatchObject({ ok: true, value: { method: "bank_transfer" } });
  });
  it("gift rows: reports each bad field", () => {
    expect(bad(g({ amount: "0" }))).toEqual(["amount"]);
    expect(bad(g({ amount: "-5" }))).toEqual(["amount"]);
    expect(bad(g({ amount: "lots" }))).toEqual(["amount"]);
    expect(bad(g({ amount: "2000000" }))).toEqual(["amount"]);
    expect(bad(g({ date: "2099-01-01" }))).toEqual(["date"]);
    expect(bad(g({ date: "1999-12-31" }))).toEqual(["date"]);
    expect(bad(g({ date: "2026-02-30" }))).toEqual(["date"]);
    expect(bad(g({ method: "bitcoin" }))).toEqual(["method"]);
    expect(bad(g({ donorEmail: "nope" }))).toEqual(["donorEmail"]);
    expect(bad(g({ donorEmail: "" }))).toEqual(["donorEmail"]);
    expect(bad(g({ amount: "x", date: "y", method: "z" })).sort()).toEqual(["amount", "date", "method"]);
  });
});
