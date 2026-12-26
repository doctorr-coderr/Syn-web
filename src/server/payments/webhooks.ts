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
import { gifts, organizations, stripeEvents } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { findOrCreateDonorByEmailTx } from "../crm/donors";
import { applyTransition } from "../gifts/status";
import { getPaymentProvider, type ProviderEvent } from "./index";

export type WebhookResult = "processed" | "duplicate" | "noted";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Handled = { note?: string };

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
  if (event.kind === "recurring_paid") return recordOnly(event, "invoice.paid", "recurring gifts arrive in Phase 7");

  const org = await resolveOrg(event);
  if ("note" in org) return recordOnly(event, typeOf(event), org.note);

  // Step 2: the slow call, before any transaction.
  let processingFee: number | null = null;
  if (event.kind === "paid" && event.paymentIntentId) {
    processingFee = await getPaymentProvider().getProcessingFee(event.paymentIntentId, event.accountId);
  }

  return withTenant(org.orgId, async (tx) => {
    const [inserted] = await tx
      .insert(stripeEvents).values({ eventId: event.eventId, type: typeOf(event) })
      .onConflictDoNothing().returning({ id: stripeEvents.id });
    if (!inserted) return "duplicate" as const; // another copy of this event won the race

    const handled = await applyEvent(tx, org.orgId, event, processingFee);
    await tx.update(stripeEvents).set({ processedAt: new Date(), note: handled.note ?? null }).where(eq(stripeEvents.id, inserted.id));
    return handled.note ? ("noted" as const) : ("processed" as const);
  });
}

async function applyEvent(tx: Tx, orgId: string, event: ProviderEvent, processingFee: number | null): Promise<Handled> {
  switch (event.kind) {
    case "paid": return handlePaid(tx, orgId, event, processingFee);
    case "expired": return handleSimple(tx, orgId, event.giftId, null, "expired");
    case "failed": return handleSimple(tx, orgId, event.giftId, event.paymentIntentId, "failed");
    case "refunded": return handleRefunded(tx, orgId, event);
    case "account_updated": {
      const rows = await tx.update(organizations).set({ stripeChargesEnabled: event.chargesEnabled })
        .where(and(eq(organizations.id, orgId), eq(organizations.stripeAccountId, event.accountId))).returning({ id: organizations.id });
      return rows.length ? {} : { note: "organisation not found for this account" };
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
  tx: Tx, orgId: string, giftId: string | null, paymentIntentId: string | null, transition: "expired" | "failed",
): Promise<Handled> {
  const gift = await loadGift(tx, orgId, { giftId, paymentIntentId });
  if (!gift) return { note: "gift not found" };
  if (gift.source !== "online") return { note: "not an online gift" };
  const changed = await applyTransition(tx, orgId, gift.id, transition);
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
    stripeCheckoutSession: event.sessionId, stripePaymentIntent: event.paymentIntentId, processingFeeCents: processingFee, donorId,
  });
  return changed ? { note } : { note: `gift is ${gift.status}, left unchanged` };
}

async function handleRefunded(tx: Tx, orgId: string, event: Extract<ProviderEvent, { kind: "refunded" }>): Promise<Handled> {
  const gift = await loadGift(tx, orgId, { paymentIntentId: event.paymentIntentId });
  if (!gift) return { note: "gift not found" };
  if (!event.fullyRefunded) return { note: "partial refund recorded only; partial refunds are not supported in this release" };
  const changed = await applyTransition(tx, orgId, gift.id, "refunded");
  return changed ? {} : { note: `gift is ${gift.status}, left unchanged` };
}
