// Stripe Checkout (Phase 4 Track B, extended in Phase 7). Contract: src/server/payments/provider.ts.
// A direct charge on the organisation's connected account: the money goes to the organisation,
// and Syn's 1% arrives as the application fee. Syn never sees a card number (FR-029): the donor
// types it on Stripe's own page.
import type { CheckoutInput, RefundInput } from "../../payments/provider";
import { getStripe } from "./client";

export async function createCheckout(input: CheckoutInput): Promise<{ url: string; providerRef: string }> {
  const stripe = getStripe();
  const options = { stripeAccount: input.stripeAccountId };
  const lineItem = (recurring?: { interval: "month" | "year" }) => ({
    quantity: 1,
    price_data: {
      currency: input.currency,
      unit_amount: input.chargeCents,
      product_data: { name: input.description },
      ...(recurring ? { recurring: { interval: recurring.interval } } : {}),
    },
  });

  if (input.recurring) {
    // A monthly or yearly gift. There is no pending gift: each payment becomes a gift when its invoice.paid webhook arrives.
    // Everything the webhooks need goes on BOTH the session and the subscription, because later invoices carry only the
    // subscription's metadata.
    if (input.giftAmountCents === undefined) throw new Error("A recurring checkout needs giftAmountCents");
    const metadata: Record<string, string> = {
      org_id: input.organizationId,
      gift_amount_cents: String(input.giftAmountCents),
      cover_fees: input.coverFees ? "true" : "false",
      interval: input.recurring.interval,
      ...(input.campaignId ? { campaign_id: input.campaignId } : {}),
    };
    // Stripe takes a percentage (two decimals) on subscriptions. The fee actually taken is read back from the charge.
    const percent = Math.round((input.applicationFeeCents * 10000) / input.chargeCents) / 100;
    const session = await stripe.checkout.sessions.create(
      {
        mode: "subscription",
        line_items: [lineItem(input.recurring)],
        customer_email: input.donorEmail,
        subscription_data: { application_fee_percent: percent, metadata },
        metadata,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      },
      options,
    );
    if (!session.url) throw new Error("Stripe returned a Checkout session without a url");
    return { url: session.url, providerRef: session.id };
  }

  if (!input.giftId) throw new Error("A one-time checkout needs a giftId");
  // Contract point 1: the gift and organisation ids go on BOTH the session and the payment intent.
  // Events such as payment_intent.payment_failed carry only the payment intent's metadata.
  const metadata = { gift_id: input.giftId, org_id: input.organizationId };
  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      line_items: [lineItem()],
      customer_email: input.donorEmail,
      payment_intent_data: { application_fee_amount: input.applicationFeeCents, metadata },
      metadata,
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
    },
    options,
  );
  if (!session.url) throw new Error("Stripe returned a Checkout session without a url");
  return { url: session.url, providerRef: session.id };
}

/**
 * Refunds the whole payment on the connected account and gives Syn's platform fee back with it (refund_application_fee),
 * so the organisation is made whole. The idempotency key makes a double click one refund. The gift itself changes only
 * when the charge.refunded webhook arrives.
 */
export async function refund(input: RefundInput): Promise<void> {
  await getStripe().refunds.create(
    {
      payment_intent: input.paymentIntentId,
      refund_application_fee: true,
      metadata: { gift_id: input.giftId },
    },
    { stripeAccount: input.stripeAccountId, idempotencyKey: input.idempotencyKey },
  );
}

export async function cancelSubscription(subscriptionId: string, stripeAccountId: string): Promise<void> {
  try {
    await getStripe().subscriptions.cancel(subscriptionId, {}, { stripeAccount: stripeAccountId });
  } catch (e) {
    // Already cancelled at Stripe: the goal is reached, so this is not an error.
    if (e instanceof Error && (e as { code?: string }).code === "resource_missing") return;
    throw e;
  }
}
