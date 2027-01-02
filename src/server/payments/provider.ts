// The payment provider interface (SDS 6.7, FR-037). Everything outside src/server/adapters/stripe
// talks to this and to Syn's own ProviderEvent shape, never to Stripe types.
//
// Contract between the two Phase 4 tracks:
//   Track B (Checkout) implements createCheckout and MUST put this on BOTH the Checkout session and
//     payment_intent_data: metadata { gift_id, org_id }. The webhooks use it to find the gift.
//   Track A (Webhooks) implements parseWebhook, getProcessingFee and the event handling.

export type CheckoutInput = {
  /** The pending gift for a one-time payment. A recurring gift has none: its gifts are made by the invoice.paid webhook. */
  giftId?: string;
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
  /** Recurring only: written on the subscription so every later webhook can find the organisation and the amounts. */
  campaignId?: string;
  giftAmountCents?: number;
  coverFees?: boolean;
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
  // One payment of a recurring gift (Stripe invoice.paid). The details come from the subscription's metadata.
  | { kind: "recurring_paid"; eventId: string; accountId: string | null; orgId: string | null; invoiceId: string;
      subscriptionId: string; customerId: string | null; amountPaidCents: number; billingReason: string | null;
      campaignId: string | null; giftAmountCents: number | null; interval: "month" | "year" | null; coverFees: boolean;
      customer: { email: string | null; name: string | null } }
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
  /** The payment behind one recurring invoice: its payment intent and the real fees, as far as Stripe has them. */
  getRecurringPaymentInfo(invoiceId: string, stripeAccountId: string | null): Promise<RecurringPaymentInfo>;
  /** Asks Stripe to refund the whole payment, including Syn's platform fee. The same idempotencyKey never refunds twice. */
  refund(input: RefundInput): Promise<void>;
  /** Cancels a recurring gift at Stripe (effective at once). */
  cancelSubscription(subscriptionId: string, stripeAccountId: string): Promise<void>;
}

export type RefundInput = { paymentIntentId: string; stripeAccountId: string; idempotencyKey: string; giftId: string };
export type RecurringPaymentInfo = {
  paymentIntentId: string | null;
  /** Stripe's card fee, or null when the balance transaction is not ready (the estimate is kept). */
  processingFeeCents: number | null;
  /** Syn's cut as Stripe actually took it (the charge's application fee), or null when unknown. */
  platformFeeCents: number | null;
};
