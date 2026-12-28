import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { pool } from "../../src/server/db/client";
import { donors } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { createCampaign, publishCampaign } from "../../src/server/campaigns/campaigns";
import { campaignsCsv, donorsCsv, giftsCsv } from "../../src/server/reports/csv";
import { buildReportResponse, wantsCsv } from "../../src/server/reports/route-handler";
import { donorsForExport, EXPORT_ROW_LIMIT, getDashboard, giftsForExport, giftsReport } from "../../src/server/reports/queries";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";
import { makeFixtures, makeTag } from "../helpers/receipt-fixtures";

const tag = makeTag("cx");
const fx = makeFixtures(tag);
const BOM = "\uFEFF";
const EVIL_NAME = `=cmd|' /C calc'!A0`;

afterAll(async () => {
  await purgeOrganisations(fx.orgIds);
  await closeOwnerPool();
  await pool.end();
});

const lines = (csv: string) => csv.replace(/\r\n$/, "").split("\r\n");
/** The body as it travels: Response.text() would drop the BOM, so the bytes are read and decoded keeping it. */
async function body(res: Response) {
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
}
const startsWithBomBytes = (b: Uint8Array) => b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;

describe("the gifts CSV", () => {
  it("starts with the BOM, has a header, writes dollars with two decimals, and quotes commas and quotes", async () => {
    const org = await fx.mkOrg();
    const c = await createCampaign(org.id, { title: `Gala, "Spring" Edition ${tag}`, story: "s", suggestedAmountsCents: [2500] });
    await publishCampaign(org.id, c.id);
    const d = await fx.mkDonor(org.id, { name: "Zoë Müller" });
    await fx.mkGift(org.id, { campaignId: c.id, donorId: d.id, amountCents: 123450, receivedOn: "2026-03-14", method: "cheque" });
    await fx.mkOnlineGift(org.id, { donorId: d.id, amountCents: 10000, coverFees: true, chargeCents: 10433, feePlatformCents: 100, feeProcessingCents: 333, paidAt: new Date("2026-03-15T10:00:00Z") });

    const res = await buildReportResponse(org.id, "gifts", { format: "csv" }, true);
    const { bytes, text } = await body(res);
    expect(startsWithBomBytes(bytes)).toBe(true); // EF BB BF, so Excel reads the accents in "Zoë Müller" correctly
    expect(text.startsWith(BOM)).toBe(true);
    const rows = lines(text);
    expect(rows[0]).toBe(`${BOM}Date,Donor,Campaign,Source,Method,Amount,Fees,Net`);
    expect(rows).toHaveLength(3);
    // newest first; the online gift has no campaign and no method, so those cells are empty
    expect(rows[1]).toBe("2026-03-15,Zoë Müller,,online,,100.00,4.33,100.00");
    expect(rows[2]).toBe(`2026-03-14,Zoë Müller,"Gala, ""Spring"" Edition ${tag}",offline,cheque,1234.50,0.00,1234.50`);
    expect(text.endsWith("\r\n")).toBe(true);
  });

  it("answers as a download: text/csv, an attachment name with the date, row counts in headers, never cached", async () => {
    const org = await fx.mkOrg();
    await fx.mkGift(org.id, { amountCents: 100 });
    const res = await buildReportResponse(org.id, "gifts", {}, true);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="syn-gifts-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers.get("x-report-total-rows")).toBe("1");
    expect(res.headers.get("x-report-truncated")).toBe("false");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("applies the same filters as the screen", async () => {
    const org = await fx.mkOrg();
    await fx.mkGift(org.id, { amountCents: 100, receivedOn: "2026-01-10" });
    await fx.mkGift(org.id, { amountCents: 200, receivedOn: "2026-02-10" });
    const res = await buildReportResponse(org.id, "gifts", { format: "csv", from: "2026-02-01", to: "2026-02-28" }, true);
    expect(lines((await body(res)).text)).toHaveLength(2); // header + one row
  });

  it("a bad filter is an error, not an empty file", async () => {
    const org = await fx.mkOrg();
    await expect(buildReportResponse(org.id, "gifts", { format: "csv", from: "yesterday" }, true)).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("spreadsheet formulas are defused", () => {
  it("a donor named =cmd|... is written with a leading apostrophe in the gifts, donors and campaigns files", async () => {
    const org = await fx.mkOrg();
    const c = await createCampaign(org.id, { title: `=SUM(A1:A9) ${tag}`, story: "s", suggestedAmountsCents: [2500] });
    const d = await fx.mkDonor(org.id, { name: EVIL_NAME, email: `${tag}-evil@d.test` });
    await withTenant(org.id, (tx) => tx.update(donors).set({ phone: "+1 555 0100", tags: ["@board", "-x"] }).where(eq(donors.id, d.id)));
    await fx.mkGift(org.id, { campaignId: c.id, donorId: d.id, amountCents: 500 });

    const gifts = lines((await body(await buildReportResponse(org.id, "gifts", {}, true))).text);
    expect(gifts[1]).toContain(`'${EVIL_NAME}`);
    expect(gifts[1]).toContain(`'=SUM(A1:A9) ${tag}`);
    expect(gifts[1]).not.toMatch(/(^|,)=/);

    const donorsFile = lines((await body(await buildReportResponse(org.id, "donors", {}, true))).text);
    expect(donorsFile[1]).toBe(`'${EVIL_NAME},${tag}-evil@d.test,'+1 555 0100,'@board; -x,5.00,1,${donorsFile[1].split(",").slice(-2).join(",")}`);
    expect(donorsFile[1].startsWith("'=cmd")).toBe(true);

    const camp = lines((await body(await buildReportResponse(org.id, "campaigns", {}, true))).text);
    expect(camp[1].startsWith(`'=SUM(A1:A9) ${tag},`)).toBe(true);
    // every cell that starts with a formula character is prefixed, in all three files
    for (const row of [...gifts.slice(1), ...donorsFile.slice(1), ...camp.slice(1)]) expect(row).not.toMatch(/(^|,)[=+\-@]/);
  });

  it("amounts are plain numbers with a decimal point: never defused, never in the locale's format", () => {
    const csv = giftsCsv([{ id: "x", date: "2026-01-02", donorName: "A", campaignTitle: null, source: "offline", method: null, amountCents: 100000000, feesCents: 0, netCents: 100000000 }]);
    expect(lines(csv)[1]).toBe("2026-01-02,A,,offline,,1000000.00,0.00,1000000.00");
  });

  it("the donors and campaigns writers build the documented columns", () => {
    expect(lines(donorsCsv([]))).toEqual([`${BOM}Name,Email,Phone,Tags,Total given,Gifts,First gift,Last gift`]);
    expect(lines(campaignsCsv([]))).toEqual([`${BOM}Campaign,Status,Goal,Raised,Percent of goal,Gifts`]);
    const row = lines(campaignsCsv([{ id: "i", title: "Wells", status: "published", goalCents: 200000, raisedCents: 123456, percent: 62, giftCount: 7 }]))[1];
    expect(row).toBe("Wells,published,2000.00,1234.56,62,7");
    expect(lines(campaignsCsv([{ id: "i", title: "No goal", status: "draft", goalCents: 0, raisedCents: 0, percent: null, giftCount: 0 }]))[1]).toBe("No goal,draft,0.00,0.00,,0");
  });
});

describe("the donors CSV", () => {
  it("has the donor details, with tags joined by '; ', and an empty first and last date for a donor who never gave", async () => {
    const org = await fx.mkOrg();
    const giver = await fx.mkDonor(org.id, { name: "Gia", email: `${tag}-gia@d.test` });
    await fx.mkDonor(org.id, { name: "Hal", email: null });
    await withTenant(org.id, (tx) => tx.update(donors).set({ tags: ["board", "major"] }).where(eq(donors.id, giver.id)));
    await fx.mkGift(org.id, { donorId: giver.id, amountCents: 2550, receivedOn: "2026-02-03" });
    await fx.mkGift(org.id, { donorId: giver.id, amountCents: 1000, receivedOn: "2026-04-05" });
    const rows = lines((await body(await buildReportResponse(org.id, "donors", {}, true))).text);
    expect(rows).toEqual([
      `${BOM}Name,Email,Phone,Tags,Total given,Gifts,First gift,Last gift`,
      `Gia,${tag}-gia@d.test,,board; major,35.50,2,2026-02-03,2026-04-05`,
      "Hal,,,,0.00,0,,",
    ]);
  });
});

describe("the 50,000-row cap", () => {
  it("a 60,000-gift report is cut at 50,000 and says so; the dashboard still counts all 60,000", async () => {
    const org = await fx.mkOrg();
    await withTenant(org.id, (tx) =>
      tx.execute(sql`
        insert into gifts (organization_id, amount_cents, status, source, method, received_on)
        select ${org.id}::uuid, 100, 'succeeded', 'offline', 'cash', date '2026-01-01' + (g % 300)
        from generate_series(1, 60000) g`),
    );

    const exp = await giftsForExport(org.id);
    expect(exp.rows).toHaveLength(EXPORT_ROW_LIMIT);
    expect(exp.total).toBe(60000);
    expect(exp.truncated).toBe(true);
    expect(exp.totals.amountCents).toBe(6_000_000); // the totals still cover every gift

    const res = await buildReportResponse(org.id, "gifts", { format: "csv" }, true);
    expect(res.headers.get("x-report-truncated")).toBe("true");
    expect(res.headers.get("x-report-total-rows")).toBe("60000");
    expect(res.headers.get("content-disposition")).toContain("-first-50000.csv");
    const { bytes, text } = await body(res);
    expect(lines(text)).toHaveLength(50_001); // header + 50,000 rows
    expect(startsWithBomBytes(bytes)).toBe(true);

    // the screen version is paged, not cut
    const page = await giftsReport(org.id, { page: 1200 });
    expect(page.rows).toHaveLength(50);
    expect(page.total).toBe(60000);
    expect((await getDashboard(org.id, "all", new Date("2026-12-27T12:00:00Z"))).totalCents).toBe(6_000_000);
  }, 120_000);

  it("a report just under the cap is not marked cut", async () => {
    const org = await fx.mkOrg();
    await fx.mkGift(org.id, { amountCents: 100 });
    const exp = await giftsForExport(org.id);
    expect([exp.rows.length, exp.truncated]).toEqual([1, false]);
    expect((await donorsForExport(org.id)).truncated).toBe(false);
  });
});

describe("how a request chooses CSV", () => {
  it("?format=csv or an address ending in .csv", () => {
    expect(wantsCsv({ format: "csv" }, false)).toBe(true);
    expect(wantsCsv({}, true)).toBe(true);
    expect(wantsCsv({}, false)).toBe(false);
    expect(wantsCsv({ format: "json" }, false)).toBe(false);
  });
});
