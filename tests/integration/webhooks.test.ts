import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, like } from "drizzle-orm";

// Stripe cannot be reached from tests: replace only the real-fee lookup, keep the real signature check.
vi.mock("../../src/server/adapters/stripe/webhooks", async (orig) => ({
  ...(await orig<typeof import("../../src/server/adapters/stripe/webhooks")>()),
  getProcessingFee: vi.fn(),
  getRecurringPaymentInfo: vi.fn().mockResolvedValue({ paymentIntentId: null, processingFeeCents: null, platformFeeCents: null }),
}));

import { getProcessingFee } from "../../src/server/adapters/stripe/webhooks";
import { getStripe } from "../../src/server/adapters/stripe/client";
import { db, pool } from "../../src/server/db/client";
import { donors, gifts, organizations, stripeEvents } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { createCampaign } from "../../src/server/campaigns/campaigns";
import { getDonorHistory } from "../../src/server/crm/donors";
import { AppError } from "../../src/server/http/errors";
import { nextStatus, type GiftStatus, type Transition } from "../../src/server/gifts/status";
import type { ProviderEvent } from "../../src/server/payments/provider";
import { processProviderEvent } from "../../src/server/payments/webhooks";
import { webhookHandler } from "../../src/server/payments/webhook-route";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

process.env.STRIPE_SECRET_KEY = "sk_test_unit_tests_only";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_platform_test";
process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_connect_test";

const feeMock = vi.mocked(getProcessingFee);
const tag = `whk${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
let evt = 0;

async function mkOrg() {
  const [o] = await db.insert(organizations)
    .values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, stripeAccountId: `acct_${tag}_${n}` }).returning();
  orgIds.push(o.id);
  return { id: o.id, acct: o.stripeAccountId! };
}
const eid = () => `${tag}_evt_${++evt}`;
async function mkGift(orgId: string, over: Partial<typeof gifts.$inferInsert> = {}) {
  const [g] = await withTenant(orgId, (tx) => tx.insert(gifts).values({
    organizationId: orgId, amountCents: 10000, chargeCents: 10433, coverFees: true, feePlatformCents: 100,
    feeProcessingCents: 333, source: "online", ...over,
  }).returning());
  return g;
}
const reload = async (orgId: string, id: string) =>
  (await withTenant(orgId, (tx) => tx.select().from(gifts).where(eq(gifts.id, id))))[0];
const paid = (o: { id: string; acct: string }, giftId: string, over: Partial<Extract<ProviderEvent, { kind: "paid" }>> = {}) =>
  ({ kind: "paid", eventId: eid(), accountId: o.acct, giftId, orgId: o.id, sessionId: `cs_${giftId}`,
     paymentIntentId: `pi_${giftId}`, amountTotalCents: 10433,
     customer: { email: "Donna@Example.org", name: "Donna Donor" }, ...over }) as ProviderEvent;
const countEvents = async (eventId: string) =>
  (await db.select().from(stripeEvents).where(eq(stripeEvents.eventId, eventId))).length;

beforeEach(() => { feeMock.mockReset(); feeMock.mockResolvedValue(333); });

afterAll(async () => {
  await purgeOrganisations(orgIds);
  await db.delete(stripeEvents).where(like(stripeEvents.eventId, `${tag}%`));
  await closeOwnerPool();
  await pool.end();
});

describe("status rules", () => {
  const cases: [GiftStatus, Transition, GiftStatus | null][] = [
    ["pending", "paid", "succeeded"], ["failed", "paid", "succeeded"], ["expired", "paid", "succeeded"],
    ["succeeded", "paid", null], ["refunded", "paid", null], ["voided", "paid", null],
    ["pending", "failed", "failed"], ["succeeded", "failed", null], ["voided", "failed", null],
    ["pending", "expired", "expired"], ["succeeded", "expired", null], ["failed", "expired", null],
    ["succeeded", "refunded", "refunded"], ["pending", "refunded", null], ["voided", "refunded", null],
  ];
  it.each(cases)("%s + %s -> %s", (from, t, to) => expect(nextStatus(from, t)).toBe(to));
});

describe("a paid event", () => {
  it("makes the gift succeeded, stores the REAL fee, saves the Stripe ids and links a new donor", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    feeMock.mockResolvedValue(331); // Stripe says 331, the estimate was 333
    expect(await processProviderEvent(paid(o, g.id))).toBe("processed");
    const after = await reload(o.id, g.id);
    expect(after.status).toBe("succeeded");
    expect(after.feeProcessingCents).toBe(331);
    expect(after.feeProcessingFinal).toBe(true);
    expect(after.stripePaymentIntent).toBe(`pi_${g.id}`);
    expect(after.stripeCheckoutSession).toBe(`cs_${g.id}`);
    expect(after.paidAt).not.toBeNull();
    expect(feeMock).toHaveBeenCalledWith(`pi_${g.id}`, o.acct);
    const donor = (await withTenant(o.id, (tx) => tx.select().from(donors).where(eq(donors.id, after.donorId!))))[0];
    expect(donor).toMatchObject({ email: "donna@example.org", name: "Donna Donor" });
  });

  it("reuses an existing donor with the same email (any letter case) and does not change that donor", async () => {
    const o = await mkOrg();
    const [d] = await withTenant(o.id, (tx) => tx.insert(donors).values({ organizationId: o.id, name: "Original Name", email: "donna@example.org", tags: ["vip"] }).returning());
    const g = await mkGift(o.id);
    await processProviderEvent(paid(o, g.id));
    const after = await reload(o.id, g.id);
    expect(after.donorId).toBe(d.id);
    const same = (await withTenant(o.id, (tx) => tx.select().from(donors).where(eq(donors.organizationId, o.id))));
    expect(same).toHaveLength(1);
    expect(same[0]).toMatchObject({ name: "Original Name", tags: ["vip"] });
  });

  it("still succeeds when Stripe sends no email: the gift just has no donor", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    await processProviderEvent(paid(o, g.id, { customer: { email: null, name: null } }));
    const after = await reload(o.id, g.id);
    expect(after.status).toBe("succeeded");
    expect(after.donorId).toBeNull();
  });

  it("a donor name that breaks our rules never blocks the payment", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    await processProviderEvent(paid(o, g.id, { customer: { email: "not an email", name: "X" } }));
    const after = await reload(o.id, g.id);
    expect(after.status).toBe("succeeded");
    expect(after.donorId).toBeNull();
  });

  it("is found by the metadata organisation when the event has no connected account", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    await processProviderEvent(paid(o, g.id, { accountId: null }));
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
  });
});

describe("duplicates and races", () => {
  it("the same event twice changes the gift once and stores one event row", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const e = paid(o, g.id);
    expect(await processProviderEvent(e)).toBe("processed");
    const first = await reload(o.id, g.id);
    expect(await processProviderEvent(e)).toBe("duplicate");
    const second = await reload(o.id, g.id);
    expect(second.updatedAt).toEqual(first.updatedAt);
    expect(await countEvents(e.eventId)).toBe(1);
    expect(feeMock).toHaveBeenCalledTimes(1);
  });

  it("20 copies arriving at the same moment: one change, one event row, no error", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const e = paid(o, g.id);
    const results = await Promise.all(Array.from({ length: 20 }, () => processProviderEvent(e)));
    expect(results.filter((r) => r === "processed")).toHaveLength(1);
    expect(results.filter((r) => r === "duplicate")).toHaveLength(19);
    expect(await countEvents(e.eventId)).toBe(1);
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
    expect(await getDonorHistory(o.id, (await reload(o.id, g.id)).donorId!).then((h) => h.giftCount)).toBe(1);
  });

  it("two DIFFERENT events about one gift (paid and failed) at once: it ends succeeded", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const failed: ProviderEvent = { kind: "failed", eventId: eid(), accountId: o.acct, giftId: g.id, orgId: o.id, paymentIntentId: `pi_${g.id}` };
    await Promise.all([processProviderEvent(failed), processProviderEvent(paid(o, g.id))]);
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
  });
});

describe("failure handling: nothing is half saved, Stripe can retry", () => {
  it("if the real-fee lookup fails, the gift stays pending, no event row is kept, and the retry works", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const e = paid(o, g.id);
    feeMock.mockRejectedValueOnce(new Error("stripe is down"));
    await expect(processProviderEvent(e)).rejects.toThrow("stripe is down");
    expect((await reload(o.id, g.id)).status).toBe("pending");
    expect(await countEvents(e.eventId)).toBe(0);
    expect(await processProviderEvent(e)).toBe("processed");
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
  });

  it("if the database fails INSIDE the transaction, the event row, the donor and the gift all roll back", async () => {
    const o = await mkOrg();
    const taken = await mkGift(o.id, { stripePaymentIntent: `pi_taken_${tag}` });
    const g = await mkGift(o.id);
    // the payment intent is already on another gift, so saving it violates the unique rule, after the donor was created
    const e = paid(o, g.id, { paymentIntentId: `pi_taken_${tag}`, customer: { email: "rollback@example.org", name: "Roll Back" } });
    await expect(processProviderEvent(e)).rejects.toThrow();
    expect((await reload(o.id, g.id)).status).toBe("pending");
    expect(await countEvents(e.eventId)).toBe(0);
    const ghost = await withTenant(o.id, (tx) => tx.select().from(donors).where(eq(donors.email, "rollback@example.org")));
    expect(ghost).toEqual([]);
    expect((await reload(o.id, taken.id)).status).toBe("pending");
  });
});

describe("things a retry cannot fix are noted and answered 200", () => {
  it("amount mismatch: stays pending, the event is stored with a note", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const e = paid(o, g.id, { amountTotalCents: 100 });
    expect(await processProviderEvent(e)).toBe("noted");
    expect((await reload(o.id, g.id)).status).toBe("pending");
    const [row] = await db.select().from(stripeEvents).where(eq(stripeEvents.eventId, e.eventId));
    expect(row.note).toMatch(/amount mismatch/);
  });

  it("a gift of ANOTHER organisation is never touched, even with its real id", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const gb = await mkGift(b.id);
    expect(await processProviderEvent(paid(a, gb.id, { orgId: a.id }))).toBe("noted");
    expect((await reload(b.id, gb.id)).status).toBe("pending");
  });

  it("an organisation in the metadata that does not match the connected account is refused", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const gb = await mkGift(b.id);
    expect(await processProviderEvent(paid(a, gb.id, { orgId: b.id }))).toBe("noted");
    expect((await reload(b.id, gb.id)).status).toBe("pending");
  });

  it("an unknown connected account, an unknown gift and a session mismatch all change nothing", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id, { stripeCheckoutSession: `cs_real_${tag}` });
    expect(await processProviderEvent(paid(o, g.id, { accountId: "acct_nobody" }))).toBe("noted");
    expect(await processProviderEvent(paid(o, "00000000-0000-4000-8000-000000000000"))).toBe("noted");
    expect(await processProviderEvent(paid(o, g.id, { sessionId: "cs_other" }))).toBe("noted");
    expect((await reload(o.id, g.id)).status).toBe("pending");
  });

  it("an offline gift cannot be paid by an event", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id, { source: "offline", method: "cash", status: "succeeded", chargeCents: null, coverFees: false });
    expect(await processProviderEvent(paid(o, g.id))).toBe("noted");
  });
});

describe("the other events", () => {
  it("failed then paid ends succeeded (the donor retried); succeeded then expired or failed stays succeeded", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    await processProviderEvent({ kind: "failed", eventId: eid(), accountId: o.acct, giftId: g.id, orgId: o.id, paymentIntentId: "pi_x" });
    expect((await reload(o.id, g.id)).status).toBe("failed");
    await processProviderEvent(paid(o, g.id));
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
    await processProviderEvent({ kind: "expired", eventId: eid(), accountId: o.acct, giftId: g.id, orgId: o.id, sessionId: "cs_x" });
    await processProviderEvent({ kind: "failed", eventId: eid(), accountId: o.acct, giftId: g.id, orgId: o.id, paymentIntentId: "pi_x" });
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
  });

  it("expired moves only a pending gift; a voided gift never changes", async () => {
    const o = await mkOrg();
    const p = await mkGift(o.id);
    const v = await mkGift(o.id, { status: "voided", voidedAt: new Date(), voidReason: "test" });
    await processProviderEvent({ kind: "expired", eventId: eid(), accountId: o.acct, giftId: p.id, orgId: o.id, sessionId: "cs_p" });
    await processProviderEvent({ kind: "expired", eventId: eid(), accountId: o.acct, giftId: v.id, orgId: o.id, sessionId: "cs_v" });
    await processProviderEvent(paid(o, v.id));
    expect((await reload(o.id, p.id)).status).toBe("expired");
    expect((await reload(o.id, v.id)).status).toBe("voided");
  });

  it("a full refund makes succeeded -> refunded; a partial refund is only noted", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    await processProviderEvent(paid(o, g.id));
    const partial: ProviderEvent = { kind: "refunded", eventId: eid(), accountId: o.acct, paymentIntentId: `pi_${g.id}`, fullyRefunded: false };
    expect(await processProviderEvent(partial)).toBe("noted");
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
    await processProviderEvent({ ...partial, eventId: eid(), fullyRefunded: true });
    expect((await reload(o.id, g.id)).status).toBe("refunded");
  });

  it("account.updated sets stripe_charges_enabled for that organisation only", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    await processProviderEvent({ kind: "account_updated", eventId: eid(), accountId: a.acct, chargesEnabled: true });
    const flag = async (id: string) => (await db.select().from(organizations).where(eq(organizations.id, id)))[0].stripeChargesEnabled;
    expect(await flag(a.id)).toBe(true);
    expect(await flag(b.id)).toBe(false);
    await processProviderEvent({ kind: "account_updated", eventId: eid(), accountId: a.acct, chargesEnabled: false });
    expect(await flag(a.id)).toBe(false);
  });

  it("unknown types and an invoice that is not a Syn recurring gift are recorded and change nothing", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const e1: ProviderEvent = { kind: "ignored", eventId: eid(), type: "customer.created" };
    const e2: ProviderEvent = { kind: "recurring_paid", eventId: eid(), accountId: o.acct, orgId: null, invoiceId: "in_1", subscriptionId: "sub_1", customerId: null, amountPaidCents: 500, billingReason: null, campaignId: null, giftAmountCents: null, interval: null, coverFees: false, customer: { email: null, name: null } };
    expect(await processProviderEvent(e1)).toBe("noted");
    expect(await processProviderEvent(e2)).toBe("noted");
    expect(await countEvents(e1.eventId)).toBe(1);
    expect((await reload(o.id, g.id)).status).toBe("pending");
  });
});

describe("donor giving history (FR-008)", () => {
  it("lists succeeded and refunded gifts with the campaign title, totals only succeeded, hides pending, and is per organisation", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const camp = await createCampaign(a.id, { title: "Clean Water", story: "s", suggestedAmountsCents: [1000] });
    const g1 = await mkGift(a.id, { campaignId: camp.id, amountCents: 10000 });
    const g2 = await mkGift(a.id, { amountCents: 2500, chargeCents: 2500, coverFees: false });
    await mkGift(a.id, { amountCents: 777 }); // pending, never shown
    await processProviderEvent(paid(a, g1.id));
    const donorId = (await reload(a.id, g1.id)).donorId!;
    await processProviderEvent(paid(a, g2.id, { amountTotalCents: 2500 }));
    await processProviderEvent({ kind: "refunded", eventId: eid(), accountId: a.acct, paymentIntentId: `pi_${g2.id}`, fullyRefunded: true });
    const h = await getDonorHistory(a.id, donorId);
    expect(h.gifts.map((x) => [x.amountCents, x.status])).toEqual(expect.arrayContaining([[10000, "succeeded"], [2500, "refunded"]]));
    expect(h.gifts).toHaveLength(2);
    expect(h.totalCents).toBe(10000);
    expect(h.giftCount).toBe(1);
    expect(h.gifts.find((x) => x.amountCents === 10000)?.campaignTitle).toBe("Clean Water");
    await expect(getDonorHistory(b.id, donorId)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("the webhook routes and their signatures", () => {
  const sign = (payload: string, secret: string) => getStripe().webhooks.generateTestHeaderString({ payload, secret });
  const post = (source: "platform" | "connect", body: string, signature: string | null) =>
    webhookHandler(source)(new Request("http://x/api/v1/webhooks", { method: "POST", body, headers: signature ? { "stripe-signature": signature } : {} }), undefined);
  const body = (o: { id: string; acct: string }, giftId: string, id = eid()) => JSON.stringify({
    id, object: "event", type: "checkout.session.completed", account: o.acct,
    data: { object: { id: `cs_${giftId}`, object: "checkout.session", mode: "payment", payment_status: "paid", amount_total: 10433,
      payment_intent: `pi_${giftId}`, metadata: { gift_id: giftId, org_id: o.id },
      customer_details: { email: "sig@example.org", name: "Sig Donor" } } },
  });

  it("a correctly signed event is accepted and changes the gift", async () => {
    const o = await mkOrg(); const g = await mkGift(o.id);
    const b = body(o, g.id);
    const res = await post("connect", b, sign(b, "whsec_connect_test"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, result: "processed" });
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
  });

  it("an altered body, a missing header, and the other route's secret are all 400 and change nothing", async () => {
    const o = await mkOrg(); const g = await mkGift(o.id);
    const b = body(o, g.id);
    const good = sign(b, "whsec_connect_test");
    expect((await post("connect", b.replace("10433", "1"), good)).status).toBe(400);
    expect((await post("connect", b, null)).status).toBe(400);
    expect((await post("connect", b, "garbage")).status).toBe(400);
    expect((await post("connect", b, sign(b, "whsec_platform_test"))).status).toBe(400);
    expect((await post("platform", b, good)).status).toBe(400);
    const res = await post("connect", b, "t=1,v1=bad");
    expect((await res.json()).error.code).toBe("invalid");
    expect((await reload(o.id, g.id)).status).toBe("pending");
  });

  it("a stale signature (older than 5 minutes) is refused", async () => {
    const o = await mkOrg(); const g = await mkGift(o.id);
    const b = body(o, g.id);
    const old = getStripe().webhooks.generateTestHeaderString({ payload: b, secret: "whsec_connect_test", timestamp: Math.floor(Date.now() / 1000) - 3600 });
    expect((await post("connect", b, old)).status).toBe(400);
  });

  it("an event type we do not handle is answered 200", async () => {
    const b = JSON.stringify({ id: eid(), object: "event", type: "customer.created", data: { object: { id: "cus_1" } } });
    const res = await post("platform", b, sign(b, "whsec_platform_test"));
    expect(res.status).toBe(200);
  });

  it("a processing failure is answered 500 so Stripe retries", async () => {
    const o = await mkOrg(); const g = await mkGift(o.id);
    const b = body(o, g.id);
    feeMock.mockRejectedValueOnce(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post("connect", b, sign(b, "whsec_connect_test"));
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect((await reload(o.id, g.id)).status).toBe("pending");
    expect((await post("connect", b, sign(b, "whsec_connect_test"))).status).toBe(200);
    expect((await reload(o.id, g.id)).status).toBe("succeeded");
  });

  it("AppError is what a bad signature throws", async () => {
    const { parseWebhook } = await import("../../src/server/adapters/stripe/webhooks");
    expect(() => parseWebhook("{}", "nope", "connect")).toThrow(AppError);
  });
});
