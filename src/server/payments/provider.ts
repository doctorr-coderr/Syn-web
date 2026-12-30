// The payment provider interface (SDS 6.7, FR-037). Everything outside src/server/adapters/stripe
// talks to this and to Syn's own ProviderEvent shape, never to Stripe types.
//
// Contract between the two Phase 4 tracks:
//   Track B (Checkout) implements createCheckout and MUST put this on BOTH the Checkout session and
//     payment_intent_data: metadata { gift_id, org_id }. The webhooks use it to find the gift.
//   Track A (Webhooks) implements parseWebhook, getProcessingFee and the event handling.

export type CheckoutInput = {
  giftId: string;
  organizationId: string;
  /** The organisation's connected Stripe account (acct_...). Direct charge on this account. */
  stripeAccountId: string;
  /** What the donor pays, in cents (already includes fees if they chose to cover them). */
  chargeCents: number;
  /** Syn's 1% platform fee, in cents. Sent to Stripe as the application fee. */
  applicationFeeCents: number;
  currency: string;
  description: string;
  successUrl: string;
  cancelUrl: string;
  /** Prefilled on the Stripe page when known. */
  donorEmail?: string;
  /** Phase 7: make it a monthly or yearly gift (Stripe subscription mode) instead of a single payment. */
  recurring?: { interval: "month" | "year" };
};

/** Syn's own event shape. Every event carries the Stripe event id, used for the duplicate check. */
export type ProviderEvent =
  | { kind: "paid"; eventId: string; accountId: string | null; giftId: string | null; orgId: string | null;
      sessionId: string; paymentIntentId: string | null; amountTotalCents: number;
      customer: { email: string | null; name: string | null } }
  | { kind: "failed"; eventId: string; accountId: string | null; giftId: string | null; orgId: string | null;
      paymentIntentId: string }
  | { kind: "expired"; eventId: string; accountId: string | null; giftId: string | null; orgId: string | null;
      sessionId: string }
  | { kind: "refunded"; eventId: string; accountId: string | null; paymentIntentId: string; fullyRefunded: boolean }
  | { kind: "recurring_paid"; eventId: string; accountId: string | null; invoiceId: string; paymentIntentId: string | null;
      amountPaidCents: number; customer: { email: string | null; name: string | null } } // handled in Phase 7
  // Phase 7 (recurring gifts). The adapter produces these; the processing is Track A's.
  | { kind: "subscription_started"; eventId: string; accountId: string | null; orgId: string | null; subscriptionId: string; customerId: string;
      sessionId: string; campaignId: string | null; amountCents: number; interval: "month" | "year"; coverFees: boolean;
      customer: { email: string | null; name: string | null } }
  | { kind: "subscription_canceled"; eventId: string; accountId: string | null; subscriptionId: string }
  | { kind: "recurring_payment_failed"; eventId: string; accountId: string | null; subscriptionId: string; invoiceId: string }
  | { kind: "account_updated"; eventId: string; accountId: string; chargesEnabled: boolean }
  | { kind: "ignored"; eventId: string; type: string };

export interface PaymentProvider {
  createCheckout(input: CheckoutInput): Promise<{ url: string; providerRef: string }>;
  /** Verifies the signature (throws InvalidError if wrong) and converts the event. */
  parseWebhook(rawBody: string, signature: string | null, source: "platform" | "connect"): ProviderEvent;
  /** The real card processing fee in cents, from Stripe's balance transaction. */
  /** null when Stripe has not produced the balance transaction yet: the gift keeps its estimated fee. */
  getProcessingFee(paymentIntentId: string, stripeAccountId: string | null): Promise<number | null>;
  refund(providerRef: string, stripeAccountId: string, amountCents?: number): Promise<void>;
}
