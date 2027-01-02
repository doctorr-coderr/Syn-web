import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, like } from "drizzle-orm";

vi.mock("../../src/server/adapters/stripe/webhooks", async (orig) => ({
  ...(await orig<typeof import("../../src/server/adapters/stripe/webhooks")>()),
  getProcessingFee: vi.fn().mockResolvedValue(null),
  getRecurringPaymentInfo: vi.fn(),
}));

import { getRecurringPaymentInfo } from "../../src/server/adapters/stripe/webhooks";
import { db, pool } from "../../src/server/db/client";
import { auditLog, campaigns, gifts, organizations, stripeEvents, subscriptions, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { createCampaign, publishCampaign } from "../../src/server/campaigns/campaigns";
import { startPublicCheckout } from "../../src/server/gifts/online";
import { AppError } from "../../src/server/http/errors";
import { can } from "../../src/server/permissions";
import type { CheckoutInput, PaymentProvider, ProviderEvent } from "../../src/server/payments/provider";
import { processProviderEvent } from "../../src/server/payments/webhooks";
import { cancelSubscriptionAsStaff, listSubscriptions } from "../../src/server/subscriptions";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

process.env.STRIPE_SECRET_KEY = "sk_test_unit_tests_only";

const infoMock = vi.mocked(getRecurringPaymentInfo);
const tag = `rec${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
let evt = 0;
const eid = () => `${tag}_evt_${++evt}`;

async function mkOrg(tier: "free" | "plus" = "plus") {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, stripeAccountId: `acct_${tag}_${n}`, stripeChargesEnabled: true, tier }).returning();
  orgIds.push(o.id);
  return { id: o.id, acct: o.stripeAccountId! };
}
const mkUser = async (orgId: string, role: "admin" | "viewer" = "admin") =>
  (await db.insert(users).values({ organizationId: orgId, email: `${tag}-${++n}@x.org`, passwordHash: "x", role }).returning())[0];
const auditFor = (orgId: string, action: string) =>
  withTenant(orgId, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.organizationId, orgId), eq(auditLog.action, action as never))));
const subs = (orgId: string) => withTenant(orgId, (tx) => tx.select().from(subscriptions));
const giftsOf = (orgId: string) => withTenant(orgId, (tx) => tx.select().from(gifts).where(eq(gifts.organizationId, orgId)));

const invoice = (o: { id: string; acct: string }, sub: string, inv: string, over: Partial<Extract<ProviderEvent, { kind: "recurring_paid" }>> = {}) => ({
  kind: "recurring_paid", eventId: eid(), accountId: o.acct, orgId: o.id, invoiceId: inv, subscriptionId: sub, customerId: "cus_1",
  amountPaidCents: 2500, billingReason: "subscription_create", campaignId: null, giftAmountCents: 2500, interval: "month", coverFees: false,
  customer: { email: "Monthly@Example.org", name: "Monthly Mo" }, ...over,
}) as ProviderEvent;

const fees = { processingFeeCents: 102, platformFeeCents: 25 };
beforeEach(() => {
  infoMock.mockReset();
  // every invoice has its own payment, as in Stripe
  infoMock.mockImplementation(async (invoiceId: string) => ({ paymentIntentId: `pi_${invoiceId}`, ...fees }));
});
afterAll(async () => {
  await purgeOrganisations(orgIds);
  await db.delete(stripeEvents).where(like(stripeEvents.eventId, `${tag}%`));
  await closeOwnerPool();
  await pool.end();
});

describe("RC-01 recurring payments arriving by webhook", () => {
  it("the first invoice makes one subscription and one gift; the same event again changes nothing", async () => {
    const o = await mkOrg();
    const ev = invoice(o, `sub_${tag}_1`, `in_${tag}_1`);
    expect(await processProviderEvent(ev)).toBe("processed");
    expect(await processProviderEvent(ev)).toBe("duplicate");
    const [s] = await subs(o.id);
    expect(s).toMatchObject({ amountCents: 2500, interval: "month", status: "active" });
    const g = await giftsOf(o.id);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ status: "succeeded", source: "online", subscriptionId: s.id, feeProcessingCents: 102, feeProcessingFinal: true, feePlatformCents: 25 });
    expect(await auditFor(o.id, "subscription.created")).toHaveLength(1);
  });

  it("a different event for the same invoice cannot make a second gift", async () => {
    const o = await mkOrg();
    await processProviderEvent(invoice(o, `sub_${tag}_2`, `in_${tag}_2`));
    await processProviderEvent(invoice(o, `sub_${tag}_2`, `in_${tag}_2`)); // new event id, same invoice
    expect(await giftsOf(o.id)).toHaveLength(1);
  });

  it("the next month's invoice is a second gift under the same subscription", async () => {
    const o = await mkOrg();
    await processProviderEvent(invoice(o, `sub_${tag}_3`, `in_${tag}_3a`));
    await processProviderEvent(invoice(o, `sub_${tag}_3`, `in_${tag}_3b`, { billingReason: "subscription_cycle" }));
    expect(await subs(o.id)).toHaveLength(1);
    const g = await giftsOf(o.id);
    expect(g).toHaveLength(2);
    expect(new Set(g.map((x) => x.subscriptionId)).size).toBe(1);
  });

  it("records what was actually paid when it differs from the agreed amount, and estimates fees when Stripe has none yet", async () => {
    const o = await mkOrg();
    infoMock.mockResolvedValue({ paymentIntentId: null, processingFeeCents: null, platformFeeCents: null });
    await processProviderEvent(invoice(o, `sub_${tag}_4`, `in_${tag}_4`, { amountPaidCents: 2000 }));
    const [g] = await giftsOf(o.id);
    expect(g).toMatchObject({ amountCents: 2000, chargeCents: 2000, coverFees: false, feeProcessingFinal: false });
  });

  it("a subscription id that belongs to another organisation is noted and nothing is recorded", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    await processProviderEvent(invoice(a, `sub_${tag}_5`, `in_${tag}_5a`));
    expect(await processProviderEvent(invoice(b, `sub_${tag}_5`, `in_${tag}_5b`))).toBe("noted");
    expect(await giftsOf(b.id)).toHaveLength(0);
    expect(await subs(b.id)).toHaveLength(0);
    expect(await giftsOf(a.id)).toHaveLength(1);
  });
});

describe("RC-02 payment failed and cancelled", () => {
  it("failed payment marks it past_due (audited); the next paid invoice makes it active again", async () => {
    const o = await mkOrg();
    await processProviderEvent(invoice(o, `sub_${tag}_6`, `in_${tag}_6a`));
    await processProviderEvent({ kind: "recurring_payment_failed", eventId: eid(), accountId: o.acct, subscriptionId: `sub_${tag}_6`, invoiceId: `in_${tag}_6b` });
    expect((await subs(o.id))[0].status).toBe("past_due");
    expect(await auditFor(o.id, "subscription.past_due")).toHaveLength(1);
    await processProviderEvent(invoice(o, `sub_${tag}_6`, `in_${tag}_6c`, { billingReason: "subscription_cycle" }));
    expect((await subs(o.id))[0].status).toBe("active");
  });

  it("customer.subscription.deleted cancels it once; an unknown subscription changes nothing", async () => {
    const o = await mkOrg();
    await processProviderEvent(invoice(o, `sub_${tag}_7`, `in_${tag}_7`));
    const del = (sub: string) => ({ kind: "subscription_canceled", eventId: eid(), accountId: o.acct, subscriptionId: sub }) as ProviderEvent;
    await processProviderEvent(del(`sub_${tag}_7`));
    await processProviderEvent(del(`sub_${tag}_7`));
    await processProviderEvent(del(`sub_${tag}_nope`));
    const [s] = await subs(o.id);
    expect(s.status).toBe("canceled");
    expect(s.canceledAt).not.toBeNull();
    expect(await auditFor(o.id, "subscription.canceled")).toHaveLength(1);
  });
});

describe("RC-03 staff cancel", () => {
  const fake = () => {
    const calls: { id: string; acct: string }[] = [];
    const provider = { cancelSubscription: async (id: string, acct: string) => { calls.push({ id, acct }); } } as unknown as PaymentProvider;
    return { provider, calls };
  };

  it("cancels at Stripe first, audits the actor, and the webhook that follows changes nothing", async () => {
    const o = await mkOrg();
    const u = await mkUser(o.id);
    await processProviderEvent(invoice(o, `sub_${tag}_8`, `in_${tag}_8`));
    const [s] = await subs(o.id);
    const { provider, calls } = fake();
    await cancelSubscriptionAsStaff(o.id, { userId: u.id }, s.id, provider);
    expect(calls).toEqual([{ id: `sub_${tag}_8`, acct: o.acct }]);
    expect((await subs(o.id))[0].status).toBe("canceled");
    const audit = await auditFor(o.id, "subscription.canceled");
    expect(audit).toHaveLength(1);
    expect(audit[0].actorUserId).toBe(u.id);
    await processProviderEvent({ kind: "subscription_canceled", eventId: eid(), accountId: o.acct, subscriptionId: `sub_${tag}_8` });
    expect(await auditFor(o.id, "subscription.canceled")).toHaveLength(1);
    // a second click is a clear refusal and never reaches Stripe again
    await expect(cancelSubscriptionAsStaff(o.id, { userId: u.id }, s.id, provider)).rejects.toMatchObject({ code: "conflict" });
    expect(calls).toHaveLength(1);
  });

  it("another organisation's recurring gift is a 404, and nothing is called", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const u = await mkUser(b.id);
    await processProviderEvent(invoice(a, `sub_${tag}_9`, `in_${tag}_9`));
    const [s] = await subs(a.id);
    const { provider, calls } = fake();
    await expect(cancelSubscriptionAsStaff(b.id, { userId: u.id }, s.id, provider)).rejects.toMatchObject({ code: "not_found" });
    expect(calls).toHaveLength(0);
    expect(await listSubscriptions(b.id)).toHaveLength(0);
    expect(await listSubscriptions(a.id)).toHaveLength(1);
  });

  it("a Free organisation can still cancel", async () => {
    const o = await mkOrg("free");
    const u = await mkUser(o.id);
    await processProviderEvent(invoice(o, `sub_${tag}_10`, `in_${tag}_10`));
    const [s] = await subs(o.id);
    await cancelSubscriptionAsStaff(o.id, { userId: u.id }, s.id, fake().provider);
    expect((await subs(o.id))[0].status).toBe("canceled");
  });

  it("only admin and finance may manage recurring gifts", () => {
    expect(can("admin", "recurring.manage")).toBe(true);
    expect(can("finance", "recurring.manage")).toBe(true);
    for (const r of ["fundraiser", "viewer", "volunteer"] as const) expect(can(r, "recurring.manage")).toBe(false);
  });
});

describe("RC-04 starting a recurring gift", () => {
  async function live(orgId: string) {
    const c = await createCampaign(orgId, { title: `Drive ${tag}`, story: "Story.", suggestedAmountsCents: [2500] });
    await publishCampaign(orgId, c.id);
    return c;
  }
  const fakeCheckout = () => {
    const calls: CheckoutInput[] = [];
    const provider = { createCheckout: async (i: CheckoutInput) => { calls.push(i); return { url: "https://checkout.example/x", providerRef: "cs_x" }; } } as unknown as PaymentProvider;
    return { provider, calls };
  };

  it("a Plus organisation gets a subscription checkout and no pending gift", async () => {
    const o = await mkOrg("plus");
    const c = await live(o.id);
    const { provider, calls } = fakeCheckout();
    const r = await startPublicCheckout(c.slug, { amountCents: 2500, frequency: "month" }, provider);
    expect(r.giftId).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ recurring: { interval: "month" }, giftAmountCents: 2500, coverFees: false, campaignId: c.id, organizationId: o.id });
    expect(calls[0].giftId).toBeUndefined();
    expect(await giftsOf(o.id)).toHaveLength(0);
  });

  it("a Free organisation is refused and Stripe is never called", async () => {
    const o = await mkOrg("free");
    const c = await live(o.id);
    const { provider, calls } = fakeCheckout();
    await expect(startPublicCheckout(c.slug, { amountCents: 2500, frequency: "year" }, provider)).rejects.toMatchObject({ status: 403 } satisfies Partial<AppError>);
    expect(calls).toHaveLength(0);
    // one-time giving still works on Free
    expect((await startPublicCheckout(c.slug, { amountCents: 2500 }, provider)).giftId).not.toBeNull();
  });

  it("the public campaign says whether recurring is on offer", async () => {
    const free = await mkOrg("free");
    const plus = await mkOrg("plus");
    const [cf, cp] = [await live(free.id), await live(plus.id)];
    const { getPublicCampaignView } = await import("../../src/server/campaigns/campaigns");
    expect((await getPublicCampaignView(cf.slug))?.campaign.recurringEnabled).toBe(false);
    expect((await getPublicCampaignView(cp.slug))?.campaign.recurringEnabled).toBe(true);
    void campaigns;
  });
});
