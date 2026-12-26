import { afterAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { auditLog, gifts, jobs, organizations, receipts } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { writeAudit } from "../../src/server/audit";
import { enqueueJob } from "../../src/server/jobs/queue";
import { formatReceiptNumber, nextReceiptNumber } from "../../src/server/receipts/numbering";
import { can } from "../../src/server/permissions";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `p5f${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}` }).returning();
  orgIds.push(o.id);
  return o.id;
}

afterAll(async () => {
  await purgeOrganisations(orgIds);
  await closeOwnerPool();
  await pool.end();
});

describe("audit log", () => {
  it("is written inside the caller's transaction: a rollback leaves no entry, a commit keeps it", async () => {
    const a = await mkOrg();
    await expect(withTenant(a, async (tx) => {
      await writeAudit(tx, { organizationId: a, actorUserId: null, action: "gift.voided", entityType: "gift", reason: "rolled back" });
      throw new Error("boom");
    })).rejects.toThrow("boom");
    expect(await withTenant(a, (tx) => tx.select().from(auditLog))).toEqual([]);
    await withTenant(a, (tx) => writeAudit(tx, { organizationId: a, actorUserId: null, action: "gift.voided", entityType: "gift", before: { amountCents: 5000 }, reason: "kept" }));
    const rows = await withTenant(a, (tx) => tx.select().from(auditLog));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "gift.voided", before: { amountCents: 5000 }, reason: "kept" });
  });

  it("is append-only: the app role cannot change or delete an entry, not even its own", async () => {
    const a = await mkOrg();
    await withTenant(a, (tx) => writeAudit(tx, { organizationId: a, actorUserId: null, action: "campaign.published", entityType: "campaign" }));
    await expect(withTenant(a, (tx) => tx.update(auditLog).set({ reason: "rewritten" }).where(eq(auditLog.organizationId, a)))).rejects.toMatchObject({ cause: { code: "42501" } }); // 42501 = insufficient privilege
    await expect(withTenant(a, (tx) => tx.delete(auditLog).where(eq(auditLog.organizationId, a)))).rejects.toMatchObject({ cause: { code: "42501" } });
    expect(await withTenant(a, (tx) => tx.select().from(auditLog))).toHaveLength(1);
  });

  it("organisation B cannot read or write organisation A's entries", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    await withTenant(a, (tx) => writeAudit(tx, { organizationId: a, actorUserId: null, action: "gift.voided", entityType: "gift" }));
    expect(await withTenant(b, (tx) => tx.select().from(auditLog))).toEqual([]);
    await expect(withTenant(b, (tx) => writeAudit(tx, { organizationId: a, actorUserId: null, action: "gift.voided", entityType: "gift" }))).rejects.toThrow();
  });
});

describe("receipt numbering", () => {
  it("starts at 1 and counts up per organisation, independently", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const seq = async (o: string) => withTenant(o, async (tx) => [await nextReceiptNumber(tx, o), await nextReceiptNumber(tx, o), await nextReceiptNumber(tx, o)]);
    expect(await seq(a)).toEqual([1, 2, 3]);
    expect(await seq(b)).toEqual([1, 2, 3]);
    expect(formatReceiptNumber(42)).toBe("R-000042");
  });

  it("30 receipts issued at the same moment get 30 different numbers with no gaps", async () => {
    const a = await mkOrg();
    const numbers = await Promise.all(Array.from({ length: 30 }, () => withTenant(a, (tx) => nextReceiptNumber(tx, a))));
    expect([...numbers].sort((x, y) => x - y)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  it("a rolled-back issue gives its number back (no gap), because the counter rolls back too", async () => {
    const a = await mkOrg();
    await withTenant(a, (tx) => nextReceiptNumber(tx, a)); // 1
    await expect(withTenant(a, async (tx) => { await nextReceiptNumber(tx, a); throw new Error("fail"); })).rejects.toThrow();
    expect(await withTenant(a, (tx) => nextReceiptNumber(tx, a))).toBe(2);
  });

  it("a correction is the same number with version + 1; the same version twice is refused; other organisations are isolated", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const [g] = await withTenant(a, (tx) => tx.insert(gifts).values({ organizationId: a, amountCents: 5000, source: "offline", method: "cash", status: "succeeded" }).returning());
    const row = (v: number) => ({ organizationId: a, giftId: g.id, number: 1, version: v, content: { x: v } });
    await withTenant(a, (tx) => tx.insert(receipts).values(row(1)));
    await withTenant(a, (tx) => tx.insert(receipts).values(row(2)));
    await expect(withTenant(a, (tx) => tx.insert(receipts).values(row(2)))).rejects.toThrow();
    expect(await withTenant(a, (tx) => tx.select().from(receipts).where(and(eq(receipts.giftId, g.id))))).toHaveLength(2);
    expect(await withTenant(b, (tx) => tx.select().from(receipts))).toEqual([]);
  });
});

describe("job queue", () => {
  it("enqueues once per key, inside the caller's transaction", async () => {
    const a = await mkOrg();
    const add = () => withTenant(a, (tx) => enqueueJob(tx, { type: "issue_receipt", organizationId: a, payload: { giftId: "g1" }, dedupeKey: `${tag}:issue_receipt:g1` }));
    expect(await add()).toBe(true);
    expect(await add()).toBe(false);
    const rows = await db.select().from(jobs).where(eq(jobs.organizationId, a));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "pending", attempts: 0, type: "issue_receipt" });
    await expect(withTenant(a, async (tx) => {
      await enqueueJob(tx, { type: "issue_receipt", organizationId: a, payload: {}, dedupeKey: `${tag}:rolled` });
      throw new Error("x");
    })).rejects.toThrow();
    expect((await db.select().from(jobs).where(sql`dedupe_key = ${tag + ":rolled"}`))).toEqual([]);
  });
});

describe("new permissions", () => {
  it("edit/void offline gifts and issue receipts: admin and finance only; the audit trail: admin only", () => {
    for (const [role, edit, receipt, audit] of [
      ["admin", true, true, true], ["finance", true, true, false], ["fundraiser", false, false, false], ["viewer", false, false, false],
    ] as const) {
      expect([role, can(role, "gift.edit_offline"), can(role, "receipt.issue"), can(role, "audit.view")]).toEqual([role, edit, receipt, audit]);
    }
    // recording an offline gift stays open to fundraisers (FR-069)
    expect(can("fundraiser", "gift.record_offline")).toBe(true);
  });
});
