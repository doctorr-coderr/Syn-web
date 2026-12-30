// Track A: turns a signed Stripe request into Syn's own ProviderEvent (SDS 6.4, 6.7).
// Nothing outside this folder sees a Stripe type.
import type Stripe from "stripe";
import { InvalidError } from "../../http/errors";
import type { ProviderEvent } from "../../payments/provider";
import { getStripe } from "./client";

type Source = "platform" | "connect";

function secretFor(source: Source): string {
  const name = source === "connect" ? "STRIPE_CONNECT_WEBHOOK_SECRET" : "STRIPE_WEBHOOK_SECRET";
  const secret = process.env[name];
  if (!secret) throw new Error(`${name} is not set (see .env.example)`); // our fault: 500, Stripe retries
  return secret;
}

/** Stripe objects reference each other either by id (string) or expanded (object). */
const idOf = (v: string | { id: string } | null | undefined): string | null =>
  v == null ? null : typeof v === "string" ? v : v.id;

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/**
 * Checks the signature over the EXACT raw body, then converts the event.
 * A missing or wrong signature is an InvalidError (the route answers 400).
 */
export function parseWebhook(rawBody: string, signature: string | null, source: Source): ProviderEvent {
  if (!signature) throw new InvalidError("Missing signature");
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(rawBody, signature, secretFor(source));
  } catch (e) {
    if (e instanceof Error && e.message.includes("is not set")) throw e;
    throw new InvalidError("Invalid signature");
  }
  return toProviderEvent(event);
}

export function toProviderEvent(event: Stripe.Event): ProviderEvent {
  const eventId = event.id;
  const accountId = event.account ?? null;

  switch (event.type) {
    case "checkout.session.completed": {
      const s = event.data.object as Stripe.Checkout.Session;
      // A session can complete with payment still to come (some bank methods). Only "paid" is money.
      if (s.payment_status !== "paid") return { kind: "ignored", eventId, type: `${event.type}:${s.payment_status}` };
      if (s.mode !== "payment") return { kind: "ignored", eventId, type: `${event.type}:${s.mode}` }; // subscriptions: Phase 7
      return {
        kind: "paid", eventId, accountId,
        giftId: str(s.metadata?.gift_id), orgId: str(s.metadata?.org_id),
        sessionId: s.id, paymentIntentId: idOf(s.payment_intent),
        amountTotalCents: s.amount_total ?? 0,
        customer: { email: s.customer_details?.email ?? null, name: s.customer_details?.name ?? null },
      };
    }
    case "checkout.session.expired": {
      const s = event.data.object as Stripe.Checkout.Session;
      return { kind: "expired", eventId, accountId, giftId: str(s.metadata?.gift_id), orgId: str(s.metadata?.org_id), sessionId: s.id };
    }
    case "payment_intent.payment_failed": {
      const pi = event.data.object as Stripe.PaymentIntent;
      return { kind: "failed", eventId, accountId, giftId: str(pi.metadata?.gift_id), orgId: str(pi.metadata?.org_id), paymentIntentId: pi.id };
    }
    case "charge.refunded": {
      const c = event.data.object as Stripe.Charge;
      const paymentIntentId = idOf(c.payment_intent);
      if (!paymentIntentId) return { kind: "ignored", eventId, type: `${event.type}:no_payment_intent` };
      // c.refunded is true only when the whole charge has been refunded.
      return { kind: "refunded", eventId, accountId, paymentIntentId, fullyRefunded: c.refunded === true };
    }
    case "account.updated": {
      const a = event.data.object as Stripe.Account;
      return { kind: "account_updated", eventId, accountId: a.id, chargesEnabled: a.charges_enabled === true };
    }
    case "invoice.paid":
      // Recurring gifts are Phase 7. Recognised, recorded, not acted on.
      return { kind: "ignored", eventId, type: event.type };
    default:
      return { kind: "ignored", eventId, type: event.type };
  }
}

/**
 * The real card processing fee in cents (SDS 6.1: "read from the balance transaction and stored").
 * With a direct charge the balance transaction lives on the connected account and its fee_details
 * lists the card fee ("stripe_fee") and Syn's cut ("application_fee") separately. Only the first counts.
 * Called BEFORE the database transaction opens.
 */
export async function getProcessingFee(
  paymentIntentId: string, stripeAccountId: string | null, waitsMs: number[] = [0, 500, 1000, 2000],
): Promise<number | null> {
  // The webhook can arrive a moment before Stripe has created the balance transaction, so ask a few times.
  for (const wait of waitsMs) {
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const pi = await getStripe().paymentIntents.retrieve(
      paymentIntentId,
      { expand: ["latest_charge.balance_transaction"] },
      stripeAccountId ? { stripeAccount: stripeAccountId } : undefined,
    );
    const charge = pi.latest_charge;
    const bt = typeof charge === "object" && charge ? charge.balance_transaction : null;
    if (bt && typeof bt === "object") return bt.fee_details.filter((f) => f.type === "stripe_fee").reduce((sum, f) => sum + f.amount, 0);
  }
  // Still not there. The payment is real, so it is recorded with the ESTIMATED fee (fee_processing_final stays false)
  // instead of failing the webhook: a failed webhook would leave a paid gift "pending", and the local Stripe CLI never retries.
  console.error("Webhook: balance transaction not available yet, recording the gift with the estimated fee");
  return null;
}
