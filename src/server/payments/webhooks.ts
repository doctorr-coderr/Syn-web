// Webhook processing (Phase 4, Track A; SDS 6.3 and 6.4). Input is Syn's own ProviderEvent, already
// signature-checked, so this file never sees Stripe types and can be tested without Stripe.
//
// The rules that matter:
//  1. The event id is inserted into stripe_events FIRST, inside the same transaction as the change.
//     A duplicate finds the row and does nothing. A failure rolls both back, so Stripe's retry starts clean.
//  2. Slow outside calls (the real fee) happen BEFORE the transaction opens.
//  3. The gift is looked up inside the organisation worked out from the event, never from the gift id alone.
//  4. Things a retry cannot fix (unknown gift, wrong amount) are noted and answered 200, not 500.
import { and, eq } from "drizzle-orm";
import { db } from "../db/client";
import { campaigns, gifts, organizations, stripeEvents } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { findOrCreateDonorByEmailTx } from "../crm/donors";
import { applyAccountUpdate } from "../org/stripe-connect";
import { applyTransition } from "../gifts/status";
import { enqueueJob } from "../jobs/queue";
import { triggerJobs } from "../jobs/trigger";
import { refreshPublicPage } from "../campaigns/cache";
import {
  handleRecurringPaid, handleRecurringPaymentFailed, handleSubscriptionCanceled, handleSubscriptionStarted,
} from "../subscriptions";
import { getPaymentProvider, type ProviderEvent, type RecurringPaymentInfo } from "./index";

export type WebhookResult = "processed" | "duplicate" | "noted";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What to do AFTER the transaction has committed. These are best-effort and must never fail the webhook. */
type Effects = { slugs?: string[]; triggerJobs?: boolean };
type Handled = { note?: string; effects?: Effects };

/** Which organisation does this event belong to? An event from a connected account is trusted by account id. */
async function resolveOrg(event: ProviderEvent): Promise<{ orgId: string } | { note: string }> {
  const accountId = "accountId" in event ? event.accountId : null;
  const metaOrg = "orgId" in event ? event.orgId : null;

  if (accountId) {
    const [org] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.stripeAccountId, accountId)).limit(1);
    if (!org) return { note: "unknown connected account" };
    if (metaOrg && metaOrg !== org.id) return { note: "organisation in metadata does not match the connected account" };
    return { orgId: org.id };
  }
  if (event.kind === "account_updated") return { note: "account event without an account" };
  if (!metaOrg || !UUID.test(metaOrg)) return { note: "no organisation on the event" };
  const [org] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, metaOrg)).limit(1);
  return org ? { orgId: org.id } : { note: "unknown organisation" };
}

async function recordOnly(event: ProviderEvent, type: string, note: string): Promise<WebhookResult> {
  await db.insert(stripeEvents).values({ eventId: event.eventId, type, note, processedAt: new Date() }).onConflictDoNothing();
  return "noted";
}

const typeOf = (e: ProviderEvent) => (e.kind === "ignored" ? e.type : e.kind);

export async function processProviderEvent(event: ProviderEvent): Promise<WebhookResult> {
  // Cheap early exit for the common duplicate. The insert below is what actually guarantees it.
  const [seen] = await db.select({ id: stripeEvents.id }).from(stripeEvents).where(eq(stripeEvents.eventId, event.eventId)).limit(1);
  if (seen) return "duplicate";

  if (event.kind === "ignored") return recordOnly(event, event.type, "not handled in this release");

  const org = await resolveOrg(event);
  if ("note" in org) return recordOnly(event, typeOf(event), org.note);

  // Step 2: the slow call, before any transaction.
  let processingFee: number | null = null;
  if (event.kind === "paid" && event.paymentIntentId) {
    processingFee = await getPaymentProvider().getProcessingFee(event.paymentIntentId, event.accountId);
  }

  // Recurring payments: the payment intent and its real fees, also before the transaction.
  let recurringInfo: RecurringPaymentInfo = { paymentIntentId: null, processingFeeCents: null, platformFeeCents: null };
  if (event.kind === "recurring_paid") recurringInfo = await getPaymentProvider().getRecurringPaymentInfo(event.invoiceId, event.accountId);

  const outcome = await withTenant(org.orgId, async (tx) => {
    const [inserted] = await tx
      .insert(stripeEvents).values({ eventId: event.eventId, type: typeOf(event) })
      .onConflictDoNothing().returning({ id: stripeEvents.id });
    if (!inserted) return { result: "duplicate" as const, effects: undefined }; // another copy of this event won the race

    const handled = await applyEvent(tx, org.orgId, event, processingFee, recurringInfo);
    await tx.update(stripeEvents).set({ processedAt: new Date(), note: handled.note ?? null }).where(eq(stripeEvents.id, inserted.id));
    return { result: handled.note ? ("noted" as const) : ("processed" as const), effects: handled.effects };
  });

  // Committed. Now the follow-up work. If it fails the gift is still correct, and the scheduled job run
  // and the 60-second page cache catch up, so a failure here must never turn into a 500 for Stripe.
  runEffects(outcome.effects);
  return outcome.result;
}

function runEffects(effects: Effects | undefined): void {
  if (!effects) return;
  try { if (effects.slugs?.length) refreshPublicPage(...effects.slugs); } catch (e) { console.error("Webhook: page refresh failed:", e instanceof Error ? e.name : typeof e); }
  try { if (effects.triggerJobs) triggerJobs(); } catch (e) { console.error("Webhook: job trigger failed:", e instanceof Error ? e.name : typeof e); }
}

/** The public page address of a gift's campaign, so its raised total can be refreshed after the commit. */
async function slugOf(tx: Tx, orgId: string, campaignId: string | null): Promise<string[]> {
  if (!campaignId) return [];
  const [c] = await tx.select({ slug: campaigns.slug }).from(campaigns).where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId))).limit(1);
  return c ? [c.slug] : [];
}

async function applyEvent(tx: Tx, orgId: string, event: ProviderEvent, processingFee: number | null, recurringInfo: RecurringPaymentInfo): Promise<Handled> {
  switch (event.kind) {
    case "paid": return handlePaid(tx, orgId, event, processingFee);
    case "expired": return handleSimple(tx, orgId, event.eventId, event.giftId, null, "expired");
    case "failed": return handleSimple(tx, orgId, event.eventId, event.giftId, event.paymentIntentId, "failed");
    case "refunded": return handleRefunded(tx, orgId, event);
    case "subscription_started": return handleSubscriptionStarted(tx, orgId, event);
    case "recurring_paid": return handleRecurringPaid(tx, orgId, event, recurringInfo);
    case "recurring_payment_failed": return handleRecurringPaymentFailed(tx, orgId, event);
    case "subscription_canceled": return handleSubscriptionCanceled(tx, orgId, event);
    case "account_updated": {
      return (await applyAccountUpdate(tx, orgId, event.accountId, event.chargesEnabled)) ? {} : { note: "organisation not found for this account" };
    }
    default: return { note: "not handled" };
  }
}

/** The gift, locked for the rest of this transaction so two events about one gift run one after the other. */
async function loadGift(tx: Tx, orgId: string, by: { giftId?: string | null; paymentIntentId?: string | null }) {
  const where = by.giftId && UUID.test(by.giftId)
    ? eq(gifts.id, by.giftId)
    : by.paymentIntentId ? eq(gifts.stripePaymentIntent, by.paymentIntentId) : null;
  if (!where) return null;
  const [gift] = await tx.select().from(gifts).where(and(eq(gifts.organizationId, orgId), where)).limit(1).for("update");
  return gift ?? null;
}

async function handleSimple(
  tx: Tx, orgId: string, eventId: string, giftId: string | null, paymentIntentId: string | null, transition: "expired" | "failed",
): Promise<Handled> {
  const gift = await loadGift(tx, orgId, { giftId, paymentIntentId });
  if (!gift) return { note: "gift not found" };
  if (gift.source !== "online") return { note: "not an online gift" };
  const changed = await applyTransition(tx, orgId, gift.id, transition, { eventId });
  return changed ? {} : { note: `gift is ${gift.status}, left unchanged` };
}

async function handlePaid(
  tx: Tx, orgId: string, event: Extract<ProviderEvent, { kind: "paid" }>, processingFee: number | null,
): Promise<Handled> {
  const gift = await loadGift(tx, orgId, { giftId: event.giftId, paymentIntentId: event.paymentIntentId });
  if (!gift) return { note: "gift not found" };
  if (gift.source !== "online") return { note: "not an online gift" };
  if (gift.status === "succeeded" || gift.status === "refunded" || gift.status === "voided") return { note: `gift is already ${gift.status}` };
  // Money checks. A retry cannot fix these, so they are noted (and logged), not thrown.
  if (gift.chargeCents !== event.amountTotalCents) {
    console.error("Webhook: amount mismatch for a gift", gift.id);
    return { note: `amount mismatch: gift expects ${gift.chargeCents}, Stripe says ${event.amountTotalCents}` };
  }
  if (gift.stripeCheckoutSession && gift.stripeCheckoutSession !== event.sessionId) return { note: "checkout session does not match the gift" };

  // FR-008: link the gift to the donor. A problem with the donor details must never stop the payment
  // from being recorded, so a bad email or name just leaves the gift without a donor.
  let donorId: string | null = null;
  let note: string | undefined;
  if (event.customer.email) {
    try {
      const { donor } = await findOrCreateDonorByEmailTx(tx, orgId, {
        name: (event.customer.name ?? event.customer.email).slice(0, 120), email: event.customer.email,
      });
      donorId = donor.id;
    } catch (e) {
      if (!(e instanceof Error) || e.name !== "ZodError") throw e;
      note = "donor details were not valid, gift saved without a donor";
    }
  }

  const changed = await applyTransition(tx, orgId, gift.id, "paid", {
    eventId: event.eventId,
    paid: { stripeCheckoutSession: event.sessionId, stripePaymentIntent: event.paymentIntentId, processingFeeCents: processingFee, donorId },
  });
  if (!changed) return { note: `gift is ${gift.status}, left unchanged` };
  // FR-038: a receipt for every successful gift. Queued in this same transaction (exactly one job per gift,
  // even if the event is repeated); the receipt worker (Track B) does the rest.
  await enqueueJob(tx, { type: "issue_receipt", organizationId: orgId, payload: { giftId: gift.id }, dedupeKey: `issue_receipt:${gift.id}` });
  return { note, effects: { slugs: await slugOf(tx, orgId, gift.campaignId), triggerJobs: true } };
}

async function handleRefunded(tx: Tx, orgId: string, event: Extract<ProviderEvent, { kind: "refunded" }>): Promise<Handled> {
  const gift = await loadGift(tx, orgId, { paymentIntentId: event.paymentIntentId });
  if (!gift) return { note: "gift not found" };
  if (!event.fullyRefunded) return { note: "partial refund recorded only; partial refunds are not supported in this release" };
  const changed = await applyTransition(tx, orgId, gift.id, "refunded", { eventId: event.eventId });
  return changed ? { effects: { slugs: await slugOf(tx, orgId, gift.campaignId) } } : { note: `gift is ${gift.status}, left unchanged` };
}
