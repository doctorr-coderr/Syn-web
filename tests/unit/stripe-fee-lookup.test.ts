import { beforeEach, describe, expect, it, vi } from "vitest";

const retrieve = vi.fn();
vi.mock("../../src/server/adapters/stripe/client", () => ({ getStripe: () => ({ paymentIntents: { retrieve } }) }));
import { getProcessingFee } from "../../src/server/adapters/stripe/webhooks";

const withFee = (fees: { type: string; amount: number }[]) => ({ latest_charge: { balance_transaction: { fee_details: fees } } });
const noBalance = { latest_charge: { balance_transaction: null } };

beforeEach(() => { retrieve.mockReset(); vi.spyOn(console, "error").mockImplementation(() => undefined); });

describe("getProcessingFee", () => {
  it("adds up only the stripe_fee lines, asking on the connected account", async () => {
    retrieve.mockResolvedValue(withFee([{ type: "stripe_fee", amount: 333 }, { type: "application_fee", amount: 100 }]));
    expect(await getProcessingFee("pi_1", "acct_1", [0])).toBe(333);
    expect(retrieve.mock.calls[0][2]).toEqual({ stripeAccount: "acct_1" });
  });
  it("waits and asks again when the balance transaction is not there yet", async () => {
    retrieve.mockResolvedValueOnce(noBalance).mockResolvedValueOnce(noBalance).mockResolvedValueOnce(withFee([{ type: "stripe_fee", amount: 59 }]));
    expect(await getProcessingFee("pi_1", "acct_1", [0, 1, 1])).toBe(59);
    expect(retrieve).toHaveBeenCalledTimes(3);
  });
  it("returns null, not an error, when it never appears, so the payment is still recorded", async () => {
    retrieve.mockResolvedValue(noBalance);
    expect(await getProcessingFee("pi_1", null, [0, 1])).toBeNull();
    expect(retrieve).toHaveBeenCalledTimes(2);
  });
  it("lets a real Stripe failure through so the webhook is retried", async () => {
    retrieve.mockRejectedValue(new Error("stripe is down"));
    await expect(getProcessingFee("pi_1", null, [0])).rejects.toThrow("stripe is down");
  });
});
