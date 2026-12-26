import { beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the Stripe client: we only look at what Syn asks Stripe to do.
const create = vi.fn();
vi.mock("../../src/server/adapters/stripe/client", () => ({
  getStripe: () => ({ checkout: { sessions: { create } } }),
}));

import { createCheckout } from "../../src/server/adapters/stripe/checkout";

const input = {
  giftId: "11111111-1111-4111-8111-111111111111",
  organizationId: "22222222-2222-4222-8222-222222222222",
  stripeAccountId: "acct_123",
  chargeCents: 10433,
  applicationFeeCents: 100,
  currency: "usd",
  description: "Gift to Hope: Clean water",
  successUrl: "http://localhost:3000/c/clean-water/thanks?gift=11111111-1111-4111-8111-111111111111",
  cancelUrl: "http://localhost:3000/c/clean-water",
  donorEmail: "donor@example.com",
};

beforeEach(() => {
  create.mockReset();
  create.mockResolvedValue({ id: "cs_test_abc", url: "https://checkout.stripe.com/c/pay/cs_test_abc" });
});

describe("createCheckout (Stripe adapter)", () => {
  it("makes a one-time payment session as a direct charge on the organisation's connected account", async () => {
    const result = await createCheckout(input);
    expect(result).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_test_abc", providerRef: "cs_test_abc" });

    const [params, options] = create.mock.calls[0];
    expect(options).toEqual({ stripeAccount: "acct_123" });
    expect(params.mode).toBe("payment");
    expect(params.success_url).toBe(input.successUrl);
    expect(params.cancel_url).toBe(input.cancelUrl);
    expect(params.customer_email).toBe("donor@example.com");
  });

  it("charges exactly the charge amount, in whole cents, as one line", async () => {
    await createCheckout(input);
    const [params] = create.mock.calls[0];
    expect(params.line_items).toHaveLength(1);
    expect(params.line_items[0].quantity).toBe(1);
    expect(params.line_items[0].price_data).toMatchObject({ currency: "usd", unit_amount: 10433 });
  });

  it("sends Syn's 1% as the application fee", async () => {
    await createCheckout(input);
    expect(create.mock.calls[0][0].payment_intent_data.application_fee_amount).toBe(100);
  });

  it("puts { gift_id, org_id } on BOTH the session and the payment intent (contract point 1)", async () => {
    await createCheckout(input);
    const [params] = create.mock.calls[0];
    const expected = { gift_id: input.giftId, org_id: input.organizationId };
    expect(params.metadata).toEqual(expected);
    expect(params.payment_intent_data.metadata).toEqual(expected);
  });

  it("leaves the email out when the donor gave none", async () => {
    await createCheckout({ ...input, donorEmail: undefined });
    expect(create.mock.calls[0][0].customer_email).toBeUndefined();
  });

  it("fails loudly if Stripe answers without a url, and passes Stripe errors up", async () => {
    create.mockResolvedValueOnce({ id: "cs_test_x", url: null });
    await expect(createCheckout(input)).rejects.toThrow(/without a url/);
    create.mockRejectedValueOnce(new Error("Stripe is down"));
    await expect(createCheckout(input)).rejects.toThrow("Stripe is down");
  });
});
