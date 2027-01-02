// Track A: turns a signed Stripe request into Syn's own ProviderEvent (SDS 6.4, 6.7).
// Nothing outside this folder sees a Stripe type.
import type Stripe from "stripe";
import { InvalidError } from "../../http/errors";
import type { ProviderEvent, RecurringPaymentInfo } from "../../payments/provider";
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
      if (s.mode === "subscription") {
        // Phase 7: a monthly or yearly gift was set up. The money arrives with invoice.paid.
        const subscriptionId = idOf(s.subscription);
        const interval = s.metadata?.interval;
        if (!subscriptionId || (interval !== "month" && interval !== "year")) return { kind: "ignored", eventId, type: `${event.type}:subscription_without_details` };
        return {
          kind: "subscription_started", eventId, accountId, orgId: str(s.metadata?.org_id), subscriptionId,
          customerId: idOf(s.customer) ?? "", sessionId: s.id, campaignId: str(s.metadata?.campaign_id),
          amountCents: Number(s.metadata?.gift_amount_cents) || 0, interval, coverFees: s.metadata?.cover_fees === "true",
          customer: { email: s.customer_details?.email ?? null, name: s.customer_details?.name ?? null },
        };
      }
      if (s.mode !== "payment") return { kind: "ignored", eventId, type: `${event.type}:${s.mode}` };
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
    case "invoice.paid": {
      const inv = event.data.object as Stripe.Invoice;
      const sub = inv.parent?.subscription_details;
      const subscriptionId = sub ? idOf(sub.subscription) : null;
      if (!subscriptionId || inv.amount_paid <= 0) return { kind: "ignored", eventId, type: `${event.type}:not_a_paid_subscription_invoice` };
      const m = sub?.metadata ?? {};
      const interval = m.interval === "month" || m.interval === "year" ? m.interval : null;
      const amount = Number(m.gift_amount_cents);
      return {
        kind: "recurring_paid", eventId, accountId, orgId: str(m.org_id), invoiceId: inv.id ?? "", subscriptionId,
        customerId: idOf(inv.customer), amountPaidCents: inv.amount_paid, billingReason: inv.billing_reason ?? null,
        campaignId: str(m.campaign_id), giftAmountCents: Number.isSafeInteger(amount) && amount > 0 ? amount : null, interval,
        coverFees: m.cover_fees === "true",
        customer: { email: inv.customer_email ?? null, name: inv.customer_name ?? null },
      };
    }
    case "invoice.payment_failed": {
      const inv = event.data.object as Stripe.Invoice;
      const subscriptionId = inv.parent?.subscription_details ? idOf(inv.parent.subscription_details.subscription) : null;
      if (!subscriptionId) return { kind: "ignored", eventId, type: `${event.type}:no_subscription` };
      return { kind: "recurring_payment_failed", eventId, accountId, subscriptionId, invoiceId: inv.id ?? "" };
    }
    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      return { kind: "subscription_canceled", eventId, accountId, subscriptionId: sub.id };
    }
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
type FeeRead = { processingFeeCents: number | null; platformFeeCents: number | null };

/** Reads the fees of one payment intent, asking a few times because the balance transaction can lag the webhook. */
async function readFees(paymentIntentId: string, stripeAccountId: string | null, waitsMs: number[]): Promise<FeeRead> {
  for (const wait of waitsMs) {
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const pi = await getStripe().paymentIntents.retrieve(
      paymentIntentId,
      { expand: ["latest_charge.balance_transaction"] },
      stripeAccountId ? { stripeAccount: stripeAccountId } : undefined,
    );
    const charge = pi.latest_charge;
    const bt = typeof charge === "object" && charge ? charge.balance_transaction : null;
    if (bt && typeof bt === "object") {
      return {
        processingFeeCents: bt.fee_details.filter((f) => f.type === "stripe_fee").reduce((sum, f) => sum + f.amount, 0),
        platformFeeCents: typeof charge === "object" && charge && typeof charge.application_fee_amount === "number" ? charge.application_fee_amount : null,
      };
    }
  }
  // Still not there. The payment is real, so it is recorded with the ESTIMATED fee (fee_processing_final stays false)
  // instead of failing the webhook: a failed webhook would leave a paid gift "pending", and the local Stripe CLI never retries.
  console.error("Webhook: balance transaction not available yet, recording the gift with the estimated fee");
  return { processingFeeCents: null, platformFeeCents: null };
}

export async function getProcessingFee(
  paymentIntentId: string, stripeAccountId: string | null, waitsMs: number[] = [0, 500, 1000, 2000],
): Promise<number | null> {
  return (await readFees(paymentIntentId, stripeAccountId, waitsMs)).processingFeeCents;
}

/** Recurring: find the payment intent behind an invoice (newer Stripe API versions list it under the invoice's payments), then its fees. */
export async function getRecurringPaymentInfo(
  invoiceId: string, stripeAccountId: string | null, waitsMs: number[] = [0, 500, 1000, 2000],
): Promise<RecurringPaymentInfo> {
  const list = await getStripe().invoicePayments.list(
    { invoice: invoiceId, status: "paid", expand: ["data.payment.payment_intent"] },
    stripeAccountId ? { stripeAccount: stripeAccountId } : undefined,
  );
  const intent = list.data.map((p) => p.payment?.payment_intent).find((pi) => !!pi);
  const paymentIntentId = idOf(intent);
  if (!paymentIntentId) return { paymentIntentId: null, processingFeeCents: null, platformFeeCents: null };
  return { paymentIntentId, ...(await readFees(paymentIntentId, stripeAccountId, waitsMs)) };
}
