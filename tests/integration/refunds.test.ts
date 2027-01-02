import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { auditLog, gifts, organizations, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { hasRefundRequest, requestRefund } from "../../src/server/gifts/refund";
import { can } from "../../src/server/permissions";
import type { PaymentProvider, RefundInput } from "../../src/server/payments/provider";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `rfd${Date.now()}`;
const orgIds: string[] = [];
let n = 0;

async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, stripeAccountId: `acct_${tag}_${n}` }).returning();
  orgIds.push(o.id);
  const [u] = await db.insert(users).values({ organizationId: o.id, email: `${tag}-${n}@x.org`, passwordHash: "x", role: "admin" }).returning();
  return { id: o.id, acct: o.stripeAccountId!, userId: u.id };
}
const mkGift = async (orgId: string, over: Partial<typeof gifts.$inferInsert> = {}) =>
  (await withTenant(orgId, (tx) => tx.insert(gifts).values({ organizationId: orgId, amountCents: 5000, source: "online", status: "succeeded", stripePaymentIntent: `pi_${tag}_${++n}`, ...over }).returning()))[0];
const fake = () => {
  const calls: RefundInput[] = [];
  return { calls, provider: { refund: async (i: RefundInput) => { calls.push(i); } } as unknown as PaymentProvider };
};
const reload = async (orgId: string, id: string) => (await withTenant(orgId, (tx) => tx.select().from(gifts).where(eq(gifts.id, id))))[0];
const codeOf = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code ?? "other"; } };

afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("RF-01 asking for a refund", () => {
  it("calls Stripe once with a fixed key, audits the reason, and leaves the gift succeeded until the webhook", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const { provider, calls } = fake();
    expect(await hasRefundRequest(o.id, g.id)).toBe(false);
    await requestRefund(o.id, { userId: o.userId }, g.id, "  Duplicate gift  ", provider);
    expect(calls).toEqual([{ paymentIntentId: g.stripePaymentIntent, stripeAccountId: o.acct, idempotencyKey: `refund:${g.id}`, giftId: g.id }]);
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
    expect(await hasRefundRequest(o.id, g.id)).toBe(true);
    const [a] = await withTenant(o.id, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.entityId, g.id), eq(auditLog.action, "gift.refund_requested"))));
    expect(a).toMatchObject({ actorUserId: o.userId, reason: "Duplicate gift" });
    // a second request is refused and never reaches Stripe
    expect(await codeOf(requestRefund(o.id, { userId: o.userId }, g.id, "again please", provider))).toBe("conflict");
    expect(calls).toHaveLength(1);
  });

  it("needs a reason", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const { provider, calls } = fake();
    for (const bad of [undefined, "", "  ", "ab", "x".repeat(501), 42]) expect(await codeOf(requestRefund(o.id, { userId: o.userId }, g.id, bad, provider))).toBe("invalid");
    expect(calls).toHaveLength(0);
  });

  it("refuses offline, imported, pending, refunded and payment-less gifts without calling Stripe", async () => {
    const o = await mkOrg();
    const { provider, calls } = fake();
    const cases: [Partial<typeof gifts.$inferInsert>, string][] = [
      [{ source: "offline", stripePaymentIntent: null }, "invalid"],
      [{ source: "imported", stripePaymentIntent: null }, "invalid"],
      [{ status: "pending" }, "conflict"],
      [{ status: "refunded" }, "conflict"],
      [{ stripePaymentIntent: null }, "conflict"],
    ];
    for (const [over, want] of cases) {
      const g = await mkGift(o.id, over);
      expect(await codeOf(requestRefund(o.id, { userId: o.userId }, g.id, "Because", provider))).toBe(want);
    }
    expect(calls).toHaveLength(0);
  });

  it("another organisation's gift is a 404", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const g = await mkGift(a.id);
    const { provider, calls } = fake();
    expect(await codeOf(requestRefund(b.id, { userId: b.userId }, g.id, "Because", provider))).toBe("not_found");
    expect(await codeOf(requestRefund(b.id, { userId: b.userId }, "not-a-uuid", "Because", provider))).toBe("not_found");
    expect(calls).toHaveLength(0);
  });

  it("a failing Stripe call leaves no request behind, so the admin can try again", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const broken = { refund: async () => { throw new Error("Stripe down"); } } as unknown as PaymentProvider;
    await expect(requestRefund(o.id, { userId: o.userId }, g.id, "Because", broken)).rejects.toThrow();
    expect(await hasRefundRequest(o.id, g.id)).toBe(false);
  });
});

describe("RF-02 who may refund", () => {
  it("admin and finance only", () => {
    expect(can("admin", "gift.refund")).toBe(true);
    expect(can("finance", "gift.refund")).toBe(true);
    for (const r of ["fundraiser", "viewer", "volunteer"] as const) expect(can(r, "gift.refund")).toBe(false);
  });
});
