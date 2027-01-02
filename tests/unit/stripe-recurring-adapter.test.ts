import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

const sessionsCreate = vi.fn();
const refundsCreate = vi.fn();
const subsCancel = vi.fn();
vi.mock("../../src/server/adapters/stripe/client", () => ({
  getStripe: () => ({ checkout: { sessions: { create: sessionsCreate } }, refunds: { create: refundsCreate }, subscriptions: { cancel: subsCancel } }),
}));

import { cancelSubscription, createCheckout, refund } from "../../src/server/adapters/stripe/checkout";
import { toProviderEvent } from "../../src/server/adapters/stripe/webhooks";

const ev = (type: string, object: unknown, account = "acct_1") => ({ id: `evt_${type}`, type, account, data: { object } }) as unknown as Stripe.Event;
const meta = { org_id: "org-1", gift_amount_cents: "2500", cover_fees: "true", interval: "month", campaign_id: "camp-1" };

beforeEach(() => { sessionsCreate.mockReset(); refundsCreate.mockReset(); subsCancel.mockReset(); sessionsCreate.mockResolvedValue({ id: "cs_1", url: "https://checkout.stripe.com/x" }); });

describe("createCheckout in subscription mode", () => {
  const base = {
    organizationId: "org-1", stripeAccountId: "acct_1", chargeCents: 2603, applicationFeeCents: 25, currency: "usd", description: "Monthly gift",
    successUrl: "http://x/ok", cancelUrl: "http://x/no", recurring: { interval: "month" as const }, giftAmountCents: 2500, coverFees: true, campaignId: "camp-1",
  };
  it("asks for a subscription on the connected account, with the details on session AND subscription", async () => {
    await createCheckout(base);
    const [params, options] = sessionsCreate.mock.calls[0];
    expect(options).toEqual({ stripeAccount: "acct_1" });
    expect(params.mode).toBe("subscription");
    expect(params.line_items[0].price_data).toMatchObject({ unit_amount: 2603, recurring: { interval: "month" } });
    expect(params.metadata).toEqual(meta);
    expect(params.subscription_data.metadata).toEqual(meta);
    expect(params.subscription_data.application_fee_percent).toBeCloseTo(0.96, 2);
    expect(params.payment_intent_data).toBeUndefined();
  });
  it("a recurring checkout without the gift amount is a programming error", async () => {
    await expect(createCheckout({ ...base, giftAmountCents: undefined })).rejects.toThrow(/giftAmountCents/);
  });
  it("a one-time checkout without a gift id is refused", async () => {
    await expect(createCheckout({ ...base, recurring: undefined })).rejects.toThrow(/giftId/);
  });
});

describe("refund and cancelSubscription", () => {
  it("refund asks for the whole payment, returns Syn's fee, on the connected account, with the idempotency key", async () => {
    await refund({ paymentIntentId: "pi_1", stripeAccountId: "acct_1", idempotencyKey: "refund:g1", giftId: "g1" });
    expect(refundsCreate).toHaveBeenCalledWith(
      { payment_intent: "pi_1", refund_application_fee: true, metadata: { gift_id: "g1" } },
      { stripeAccount: "acct_1", idempotencyKey: "refund:g1" },
    );
  });
  it("cancelSubscription treats an already-gone subscription as done, but not other errors", async () => {
    subsCancel.mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "resource_missing" }));
    await expect(cancelSubscription("sub_1", "acct_1")).resolves.toBeUndefined();
    subsCancel.mockRejectedValueOnce(new Error("Stripe is down"));
    await expect(cancelSubscription("sub_1", "acct_1")).rejects.toThrow("Stripe is down");
    expect(subsCancel.mock.calls[0]).toEqual(["sub_1", {}, { stripeAccount: "acct_1" }]);
  });
});

describe("toProviderEvent for recurring gifts", () => {
  it("checkout.session.completed in subscription mode is subscription_started", () => {
    const e = toProviderEvent(ev("checkout.session.completed", {
      id: "cs_1", mode: "subscription", payment_status: "paid", subscription: "sub_1", customer: "cus_1", metadata: meta,
      customer_details: { email: "a@b.org", name: "A B" },
    }));
    expect(e).toMatchObject({ kind: "subscription_started", subscriptionId: "sub_1", customerId: "cus_1", orgId: "org-1", amountCents: 2500, interval: "month", coverFees: true, campaignId: "camp-1" });
  });
  it("a subscription session without our metadata is ignored", () => {
    expect(toProviderEvent(ev("checkout.session.completed", { id: "cs", mode: "subscription", payment_status: "paid", subscription: "sub_1", metadata: {} })).kind).toBe("ignored");
  });
  const invoice = (over: Record<string, unknown> = {}) => ({
    id: "in_1", customer: "cus_1", amount_paid: 2603, billing_reason: "subscription_cycle", customer_email: "a@b.org", customer_name: "A B",
    parent: { subscription_details: { subscription: "sub_1", metadata: meta } }, ...over,
  });
  it("invoice.paid is recurring_paid with the amounts from the subscription's metadata", () => {
    expect(toProviderEvent(ev("invoice.paid", invoice()))).toMatchObject({
      kind: "recurring_paid", invoiceId: "in_1", subscriptionId: "sub_1", customerId: "cus_1", amountPaidCents: 2603, giftAmountCents: 2500,
      interval: "month", coverFees: true, billingReason: "subscription_cycle", orgId: "org-1",
    });
  });
  it("invoice.paid for something that is not a paid subscription invoice is ignored", () => {
    expect(toProviderEvent(ev("invoice.paid", invoice({ parent: null }))).kind).toBe("ignored");
    expect(toProviderEvent(ev("invoice.paid", invoice({ amount_paid: 0 }))).kind).toBe("ignored");
  });
  it("invoice.payment_failed and customer.subscription.deleted", () => {
    expect(toProviderEvent(ev("invoice.payment_failed", invoice()))).toMatchObject({ kind: "recurring_payment_failed", subscriptionId: "sub_1", invoiceId: "in_1" });
    expect(toProviderEvent(ev("invoice.payment_failed", invoice({ parent: null }))).kind).toBe("ignored");
    expect(toProviderEvent(ev("customer.subscription.deleted", { id: "sub_1" }))).toMatchObject({ kind: "subscription_canceled", subscriptionId: "sub_1" });
  });
});
