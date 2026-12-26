import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const linkCreate = vi.fn();
vi.mock("../../src/server/adapters/stripe/client", () => ({
  getStripe: () => ({ accounts: { create }, accountLinks: { create: linkCreate } }),
}));

import { createConnectedAccount, createOnboardingLink } from "../../src/server/adapters/stripe/connect";

beforeEach(() => {
  create.mockReset(); linkCreate.mockReset();
  create.mockResolvedValue({ id: "acct_123" });
  linkCreate.mockResolvedValue({ url: "https://connect.stripe.com/setup/x" });
});

describe("Stripe Connect adapter", () => {
  it("creates the account with controller settings and NOT the retired `type` field", async () => {
    expect(await createConnectedAccount("org-1")).toBe("acct_123");
    const params = create.mock.calls[0][0];
    expect(params).not.toHaveProperty("type");
    expect(params.controller).toEqual({
      stripe_dashboard: { type: "express" },
      fees: { payer: "account" }, // the organisation pays Stripe's card fees (BR-03)
      losses: { payments: "stripe" }, // Stripe carries the chargeback risk
      requirement_collection: "stripe",
    });
    expect(params.capabilities).toEqual({ card_payments: { requested: true }, transfers: { requested: true } });
    expect(params.metadata).toEqual({ org_id: "org-1" });
  });

  it("asks for a one-time onboarding link with return and refresh addresses", async () => {
    expect(await createOnboardingLink("acct_123", "http://x/return", "http://x/refresh")).toBe("https://connect.stripe.com/setup/x");
    expect(linkCreate).toHaveBeenCalledWith({ account: "acct_123", type: "account_onboarding", return_url: "http://x/return", refresh_url: "http://x/refresh" });
  });
});
