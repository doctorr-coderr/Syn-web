// Stripe Checkout (Phase 4, Track B). Contract: src/server/payments/provider.ts.
// A direct charge on the organisation's connected account: the money goes to the organisation,
// and Syn's 1% arrives as the application fee. Syn never sees a card number (FR-029): the donor
// types it on Stripe's own page.
import type { CheckoutInput } from "../../payments/provider";
import { getStripe } from "./client";

export async function createCheckout(input: CheckoutInput): Promise<{ url: string; providerRef: string }> {
  // Contract point 1: the gift and organisation ids go on BOTH the session and the payment intent.
  // Events such as payment_intent.payment_failed carry only the payment intent's metadata.
  const metadata = { gift_id: input.giftId, org_id: input.organizationId };

  const session = await getStripe().checkout.sessions.create(
    {
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: input.currency,
            unit_amount: input.chargeCents,
            product_data: { name: input.description },
          },
        },
      ],
      customer_email: input.donorEmail,
      payment_intent_data: { application_fee_amount: input.applicationFeeCents, metadata },
      metadata,
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
    },
    { stripeAccount: input.stripeAccountId },
  );

  if (!session.url) throw new Error("Stripe returned a Checkout session without a url");
  return { url: session.url, providerRef: session.id };
}

export async function refund(): Promise<void> {
  throw new Error("refund is built in Phase 7");
}
