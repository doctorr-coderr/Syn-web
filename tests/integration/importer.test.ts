import { afterAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { auditLog, donors, gifts, imports, organizations, receipts } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { createCampaign, getCampaignProgress, publishCampaign } from "../../src/server/campaigns/campaigns";
import { createDonor, getDonorHistory, listDonors } from "../../src/server/crm/donors";
import { AppError } from "../../src/server/http/errors";
import { getImport, listImports, previewImport, repreviewImport, runImport, undoImport } from "../../src/server/importer";
import { listGifts } from "../../src/server/gifts/queries";
import { can } from "../../src/server/permissions";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

// One test forces a failure at the very end of a run (the audit write) to prove everything rolls back.
let failAudit = false;
vi.mock("../../src/server/audit", async (orig) => {
  const m = await orig<typeof import("../../src/server/audit")>();
  return { ...m, writeAudit: (...a: Parameters<typeof m.writeAudit>) => { if (failAudit) throw new Error("boom"); return m.writeAudit(...a); } };
});

const tag = `imp${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
const TODAY = new Date("2026-12-26T10:00:00Z");
const actor = { userId: null as unknown as string };

async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}` }).returning();
  orgIds.push(o.id);
  return o.id;
}
async function mkCampaign(orgId: string, title = "Clean Water") {
  const c = await createCampaign(orgId, { title, story: "A story.", suggestedAmountsCents: [1000], goalCents: 100000 });
  return publishCampaign(orgId, c.id);
}
const code = async (p: Promise<unknown>) => { try { await p; return "no error"; } catch (e) { return e instanceof AppError ? e.code : (e as Error).name; } };

const donorCsv = (rows: string[][]) => ["Name,Email,Phone,Tags", ...rows.map((r) => r.join(","))].join("\n");
const giftCsv = (rows: string[][]) => ["Donor Email,Amount,Date,Method,Campaign,Note", ...rows.map((r) => r.join(","))].join("\n");

/** Upload then run with the guessed mapping, like the screens do. */
async function upload(orgId: string, kind: "donors" | "gifts", text: string) {
  return previewImport(orgId, actor, { kind, filename: "file.csv", text }, TODAY);
}
async function runAll(orgId: string, kind: "donors" | "gifts", text: string) {
  const p = await upload(orgId, kind, text);
  const r = await runImport(orgId, actor, p.import.id, { text, mapping: p.mapping }, TODAY);
  return { p, r };
}
const countOf = async (orgId: string, table: typeof donors | typeof gifts) =>
  (await withTenant(orgId, (tx) => tx.select({ c: sql<number>`count(*)::int` }).from(table).where(eq(table.organizationId, orgId))))[0].c;

afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("IM-01: importing donors", () => {
  it("creates 50 donors with import_id set; the same file again creates none", async () => {
    const o = await mkOrg();
    const csv = donorCsv(Array.from({ length: 50 }, (_, i) => [`Donor ${i}`, `d${i}@x.org`, "", "annual"]));
    const { r } = await runAll(o, "donors", csv);
    expect(r.import).toMatchObject({ status: "completed", createdCount: 50, updatedCount: 0, skippedCount: 0, errorCount: 0, totalRows: 50 });
    expect(await countOf(o, donors)).toBe(50);
    const tagged = await withTenant(o, (tx) => tx.select({ c: sql<number>`count(*)::int` }).from(donors).where(eq(donors.importId, r.import.id)));
    expect(tagged[0].c).toBe(50);

    const again = await runAll(o, "donors", csv);
    expect(again.r.import).toMatchObject({ createdCount: 0, updatedCount: 0, skippedCount: 50 });
    expect(await countOf(o, donors)).toBe(50);
  });

  it("matches emails whatever the letter case, and skips repeats inside the file", async () => {
    const o = await mkOrg();
    await createDonor(o, { name: "Existing", email: "e@x.org" });
    const { r } = await runAll(o, "donors", donorCsv([["Other Name", "E@X.ORG", "", ""], ["New", "n@x.org", "", ""], ["New again", "n@x.org", "", ""]]));
    expect(r.import).toMatchObject({ createdCount: 1, skippedCount: 2 });
    expect(await countOf(o, donors)).toBe(2);
  });

  it("a donor without an email is not created twice by a second upload", async () => {
    const o = await mkOrg();
    const csv = donorCsv([["Walk In", "", "", ""]]);
    await runAll(o, "donors", csv);
    const again = await runAll(o, "donors", csv);
    expect(again.r.import.createdCount).toBe(0);
    expect(await countOf(o, donors)).toBe(1);
  });
});

describe("IM-02: an existing donor is filled in, never overwritten", () => {
  it("adds a missing phone and new tags but keeps the stored name and phone", async () => {
    const o = await mkOrg();
    const a = await createDonor(o, { name: "Real Name", email: "a@x.org", phone: "111", tags: ["board"] });
    const b = await createDonor(o, { name: "Bea", email: "b@x.org" });
    const { r } = await runAll(o, "donors", donorCsv([["Wrong Name", "a@x.org", "999", "major"], ["Bea", "b@x.org", "222", ""]]));
    expect(r.import).toMatchObject({ createdCount: 0, updatedCount: 2 });
    const [da] = (await listDonors(o, {})).donors.filter((d) => d.id === a.id);
    const [db_] = (await listDonors(o, {})).donors.filter((d) => d.id === b.id);
    expect(da).toMatchObject({ name: "Real Name", phone: "111" });
    expect([...da.tags].sort()).toEqual(["board", "major"]);
    expect(db_).toMatchObject({ phone: "222" });
  });
});

describe("IM-03: importing gifts", () => {
  it("creates imported gifts that count in totals and history, with no fee and no receipt", async () => {
    const o = await mkOrg();
    const camp = await mkCampaign(o);
    const known = await createDonor(o, { name: "Known", email: "k@x.org" });
    const csv = giftCsv([["k@x.org", "\"$1,250.00\"", "2025-03-04", "Cheque", "clean water", "#1042"], ["new@x.org", "50", "12/25/2025", "", "", ""]]);
    const { p, r } = await runAll(o, "gifts", csv);
    expect(p.counts).toEqual({ create: 2, update: 0, skip: 0, problem: 0 });
    expect(p.ambiguousDates).toBe(0); // 12/25 cannot be day-first
    expect(r.import).toMatchObject({ status: "completed", createdCount: 2 });
    expect(r.donorsCreated).toBe(1);
    expect(r.slugs).toEqual([camp.slug]);

    const list = (await listGifts(o)).gifts;
    expect(list).toHaveLength(2);
    expect(list.every((g) => g.source === "imported" && g.status === "succeeded")).toBe(true);
    const big = list.find((g) => g.amountCents === 125000)!;
    expect(big).toMatchObject({ method: "cheque", note: "#1042", campaignId: camp.id, chargeCents: null, feePlatformCents: 0, feeProcessingCents: 0 });
    expect(big.date.toISOString().slice(0, 10)).toBe("2025-03-04");
    expect((await getDonorHistory(o, known.id)).totalCents).toBe(125000);
    expect((await getCampaignProgress(camp.id)).raisedCents).toBe(125000);
    const fresh = (await listDonors(o, {})).donors.find((d) => d.email === "new@x.org")!;
    expect(fresh.name).toBe("new@x.org");
    expect((await getDonorHistory(o, fresh.id)).totalCents).toBe(5000);
    // Imported gifts are never receipted: nothing issued, and the receipt rule (Phase 5) refuses the source.
    expect(await withTenant(o, (tx) => tx.select().from(receipts))).toHaveLength(0);
  });

  it("finds a donor by exact name when there is no email, and refuses an unknown or shared name", async () => {
    const o = await mkOrg();
    await createDonor(o, { name: "Solo Donor", email: "solo@x.org" });
    await createDonor(o, { name: "Twin", email: "t1@x.org" });
    await createDonor(o, { name: "Twin", email: "t2@x.org" });
    const csv = "Donor Name,Amount,Date\nsolo donor,10,2025-01-01\nTwin,10,2025-01-01\nNobody,10,2025-01-01";
    const p = await upload(o, "gifts", csv);
    expect(p.counts).toEqual({ create: 1, update: 0, skip: 0, problem: 2 });
    expect(p.problems.map((x) => x.message).join(" | ")).toMatch(/More than one donor/);
    expect(p.problems.map((x) => x.message).join(" | ")).toMatch(/No donor has this name/);
  });
});

describe("IM-04: the same gift file twice does not double the money", () => {
  it("skips gifts already imported, and a repeat inside one file", async () => {
    const o = await mkOrg();
    const csv = giftCsv([["a@x.org", "100", "2025-05-01", "cash", "", ""], ["a@x.org", "100", "2025-05-01", "cash", "", ""], ["a@x.org", "100", "2025-05-02", "cash", "", ""]]);
    const first = await runAll(o, "gifts", csv);
    expect(first.r.import).toMatchObject({ createdCount: 2, skippedCount: 1 });
    const second = await runAll(o, "gifts", csv);
    expect(second.r.import).toMatchObject({ createdCount: 0, skippedCount: 3 });
    expect(await countOf(o, gifts)).toBe(2);
  });
});

describe("IM-05: bad rows", () => {
  it("reports each problem by row and field, saves nothing for them and still imports the good rows", async () => {
    const o = await mkOrg();
    await mkCampaign(o);
    const csv = giftCsv([
      ["ok@x.org", "25", "2025-01-01", "cash", "", ""],        // row 2 good
      ["bad-email", "25", "2025-01-01", "cash", "", ""],        // row 3
      ["z@x.org", "$0", "2025-01-01", "cash", "", ""],          // row 4
      ["z@x.org", "-5", "2025-01-01", "cash", "", ""],          // row 5
      ["z@x.org", "lots", "2025-01-01", "cash", "", ""],        // row 6
      ["z@x.org", "10", "2099-01-01", "cash", "", ""],          // row 7
      ["z@x.org", "10", "2025-01-01", "cash", "No Such", ""],   // row 8
    ]);
    const { p, r } = await runAll(o, "gifts", csv);
    expect(p.counts).toEqual({ create: 1, update: 0, skip: 0, problem: 6 });
    expect(p.problems.map((x) => [x.row, x.field])).toEqual([[3, "donorEmail"], [4, "amount"], [5, "amount"], [6, "amount"], [7, "date"], [8, "campaign"]]);
    expect(r.import).toMatchObject({ status: "completed", createdCount: 1, errorCount: 6 });
    expect(await countOf(o, gifts)).toBe(1);
    expect(await countOf(o, donors)).toBe(1); // z@x.org was never created: all its rows were bad
    expect((await getImport(o, r.import.id)).errors).toHaveLength(6);
  });

  it("an all-bad file saves nothing and the import is marked failed", async () => {
    const o = await mkOrg();
    const csv = giftCsv([["a@x.org", "0", "2025-01-01", "", "", ""], ["b@x.org", "1", "2099-01-01", "", "", ""]]);
    const p = await upload(o, "gifts", csv);
    expect(await code(runImport(o, actor, p.import.id, { text: csv, mapping: p.mapping }, TODAY))).toBe("invalid");
    expect((await getImport(o, p.import.id)).status).toBe("failed");
    expect(await countOf(o, gifts)).toBe(0);
    expect(await countOf(o, donors)).toBe(0);
  });

  it("an unusable mapping is reported on the preview, and a run with it is refused", async () => {
    const o = await mkOrg();
    const csv = "Foo,Bar\n1,2";
    const p = await upload(o, "donors", csv);
    expect(p.mappingError).toMatch(/name/);
    expect(p.counts).toBeNull();
    expect(await code(runImport(o, actor, p.import.id, { text: csv, mapping: p.mapping }, TODAY))).toBe("invalid");
    const fixed = await repreviewImport(o, p.import.id, { text: csv, mapping: { Foo: "name" } }, TODAY);
    expect(fixed.mappingError).toBeNull();
    expect(fixed.counts?.create).toBe(1);
  });
});

describe("IM-06: the preview saves nothing", () => {
  it("leaves donors and gifts untouched, however often it is repeated", async () => {
    const o = await mkOrg();
    await createDonor(o, { name: "Before", email: "b@x.org" });
    const csv = giftCsv([["b@x.org", "10", "2025-01-01", "", "", ""], ["new@x.org", "10", "2025-01-02", "", "", ""]]);
    const p = await upload(o, "gifts", csv);
    await repreviewImport(o, p.import.id, { text: csv, mapping: p.mapping }, TODAY);
    expect(p.counts?.create).toBe(2);
    expect(p.rows).toHaveLength(2);
    expect(await countOf(o, donors)).toBe(1);
    expect(await countOf(o, gifts)).toBe(0);
    expect((await getImport(o, p.import.id)).status).toBe("previewed");
  });

  it("flags month-first dates that could be day-first", async () => {
    const o = await mkOrg();
    const p = await upload(o, "gifts", giftCsv([["a@x.org", "10", "03/04/2025", "", "", ""], ["a@x.org", "10", "12/25/2025", "", "", ""]]));
    expect(p.ambiguousDates).toBe(1);
  });

  it("a run needs the same file that was uploaded", async () => {
    const o = await mkOrg();
    const csv = donorCsv([["A", "a@x.org", "", ""]]);
    const p = await upload(o, "donors", csv);
    expect(await code(runImport(o, actor, p.import.id, { text: csv + "\nB,b@x.org,,", mapping: p.mapping }, TODAY))).toBe("invalid");
    expect(await countOf(o, donors)).toBe(0);
  });
});

describe("IM-07: undo", () => {
  it("voids the gifts, removes untouched new donors, keeps donors with other gifts, and refuses a second undo", async () => {
    const o = await mkOrg();
    const camp = await mkCampaign(o);
    const known = await createDonor(o, { name: "Known", email: "k@x.org" });
    const csv = giftCsv([["k@x.org", "100", "2025-01-01", "", "clean water", ""], ["new@x.org", "50", "2025-01-02", "", "clean water", ""]]);
    const { r } = await runAll(o, "gifts", csv);
    expect((await getCampaignProgress(camp.id)).raisedCents).toBe(15000);

    const u = await undoImport(o, actor, r.import.id);
    expect(u).toMatchObject({ giftsVoided: 2, donorsRemoved: 0, slugs: [camp.slug] }); // new@x.org keeps its (voided) gift
    expect(u.import.status).toBe("undone");
    expect((await getCampaignProgress(camp.id)).raisedCents).toBe(0);
    expect((await getDonorHistory(o, known.id)).totalCents).toBe(0);
    const rows = await withTenant(o, (tx) => tx.select().from(gifts).where(eq(gifts.importId, r.import.id)));
    expect(rows).toHaveLength(2);
    expect(rows.every((g) => g.status === "voided" && g.voidReason === "Import undone" && g.voidedAt)).toBe(true);
    expect(await code(undoImport(o, actor, r.import.id))).toBe("conflict");
    const entries = await withTenant(o, (tx) => tx.select().from(auditLog).where(eq(auditLog.entityId, r.import.id)));
    expect(entries.map((e) => e.action).sort()).toEqual(["import.run", "import.undone"]);

    // After an undo the same file can be imported again.
    const again = await runAll(o, "gifts", csv);
    expect(again.r.import.createdCount).toBe(2);
  });

  it("removes donors a donor-file import created, but not donors it only updated", async () => {
    const o = await mkOrg();
    const old = await createDonor(o, { name: "Old", email: "old@x.org" });
    const { r } = await runAll(o, "donors", donorCsv([["Old", "old@x.org", "555", ""], ["Fresh", "fresh@x.org", "", ""]]));
    expect(await countOf(o, donors)).toBe(2);
    const u = await undoImport(o, actor, r.import.id);
    expect(u).toMatchObject({ giftsVoided: 0, donorsRemoved: 1 });
    const left = (await listDonors(o, {})).donors;
    expect(left.map((d) => d.id)).toEqual([old.id]);
  });

  it("only a completed import can be undone", async () => {
    const o = await mkOrg();
    const p = await upload(o, "donors", donorCsv([["A", "a@x.org", "", ""]]));
    expect(await code(undoImport(o, actor, p.import.id))).toBe("conflict");
  });

  it("running an import twice is refused", async () => {
    const o = await mkOrg();
    const csv = donorCsv([["A", "a@x.org", "", ""]]);
    const { p } = await runAll(o, "donors", csv);
    expect(await code(runImport(o, actor, p.import.id, { text: csv, mapping: p.mapping }, TODAY))).toBe("conflict");
  });

  it("20 simultaneous runs of one import create the donors once", async () => {
    const o = await mkOrg();
    const csv = donorCsv([["A", "a@x.org", "", ""], ["B", "b@x.org", "", ""]]);
    const p = await upload(o, "donors", csv);
    const results = await Promise.all(Array.from({ length: 20 }, () => code(runImport(o, actor, p.import.id, { text: csv, mapping: p.mapping }, TODAY))));
    expect(results.filter((x) => x === "no error")).toHaveLength(1);
    expect(results.filter((x) => x === "conflict")).toHaveLength(19);
    expect(await countOf(o, donors)).toBe(2);
  });
});

describe("IM-08: a failure in the middle saves nothing", () => {
  it("rolls back donors and gifts when the last step fails", async () => {
    const o = await mkOrg();
    const csv = giftCsv([["a@x.org", "10", "2025-01-01", "", "", ""], ["b@x.org", "10", "2025-01-02", "", "", ""]]);
    const p = await upload(o, "gifts", csv);
    failAudit = true;
    try { await expect(runImport(o, actor, p.import.id, { text: csv, mapping: p.mapping }, TODAY)).rejects.toThrow("boom"); } finally { failAudit = false; }
    expect(await countOf(o, donors)).toBe(0);
    expect(await countOf(o, gifts)).toBe(0);
    expect((await getImport(o, p.import.id)).status).toBe("previewed");
    // and it can still be run afterwards
    const r = await runImport(o, actor, p.import.id, { text: csv, mapping: p.mapping }, TODAY);
    expect(r.import.createdCount).toBe(2);
  });
});

describe("IM-09: who may import, and other organisations", () => {
  it("only admin and finance have import.run", () => {
    expect(["admin", "finance", "fundraiser", "viewer"].map((r) => can(r, "import.run"))).toEqual([true, true, false, false]);
  });

  it("organisation B cannot read, preview, run or undo A's import, and cannot use A's campaign names", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    await mkCampaign(a, "Only A");
    const csv = giftCsv([["x@x.org", "10", "2025-01-01", "", "", ""]]);
    const { p, r } = await runAll(a, "gifts", csv);
    expect(await code(getImport(b, p.import.id))).toBe("not_found");
    expect(await code(repreviewImport(b, p.import.id, { text: csv, mapping: p.mapping }, TODAY))).toBe("not_found");
    expect(await code(runImport(b, actor, p.import.id, { text: csv, mapping: p.mapping }, TODAY))).toBe("not_found");
    expect(await code(undoImport(b, actor, r.import.id))).toBe("not_found");
    expect(await listImports(b)).toHaveLength(0);
    expect(await code(getImport(a, "not-a-uuid"))).toBe("not_found");

    const bad = await upload(b, "gifts", giftCsv([["y@x.org", "10", "2025-01-01", "", "Only A", ""]]));
    expect(bad.problems).toEqual([{ row: 2, field: "campaign", message: "No campaign has this name" }]);
    // A's donor with the same email is not matched from B: B gets its own donor.
    const ok = await runAll(b, "gifts", csv);
    expect(ok.r.donorsCreated).toBe(1);
    expect(await countOf(a, donors)).toBe(1);
  });
});

describe("audit and stored data", () => {
  it("the audit entry holds counts and no personal data; the import row holds no file text or emails", async () => {
    const o = await mkOrg();
    const { r } = await runAll(o, "donors", donorCsv([["Secret Person", "secret@x.org", "5551234", "vip"], ["=cmd|' /C calc'!A0", "evil@x.org", "", ""]]));
    const [entry] = await withTenant(o, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.entityId, r.import.id), eq(auditLog.action, "import.run"))));
    expect(entry.after).toEqual({ kind: "donors", created: 2, updated: 0, skipped: 0, problemRows: 0, donorsCreated: 2 });
    const text = JSON.stringify(entry) + JSON.stringify(await getImport(o, r.import.id));
    for (const secret of ["secret@x.org", "Secret Person", "5551234", "evil@x.org"]) expect(text).not.toContain(secret);
    // a formula-looking name is stored as typed
    expect((await listDonors(o, {})).donors.some((d) => d.name === "=cmd|' /C calc'!A0")).toBe(true);
  });

  it("problems stored for the screen never contain the typed value", async () => {
    const o = await mkOrg();
    const p = await upload(o, "gifts", giftCsv([["person@x.org", "5551234-secret", "2025-01-01", "", "", ""]]));
    expect(JSON.stringify(p.problems)).not.toContain("5551234-secret");
  });

  it("imports table is private to the organisation (row-level security)", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    await upload(a, "donors", donorCsv([["A", "a@x.org", "", ""]]));
    expect(await withTenant(b, (tx) => tx.select().from(imports))).toHaveLength(0);
  });
});
