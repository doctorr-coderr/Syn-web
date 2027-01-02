// Recurring gifts (Phase 7, Track A). A subscription row says what a donor agreed to; every payment is an ordinary
// gift (source online, subscription_id set) made by the invoice.paid webhook. The webhooks are the only thing that
// creates gifts; staff can only cancel. Everything here runs inside the webhook's transaction or an org-scoped one.
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "../audit";
import { campaigns, donors, gifts, organizations, subscriptions } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { findOrCreateDonorByEmailTx } from "../crm/donors";
import { quote } from "../fees";
import { ConflictError, NotFoundError } from "../http/errors";
import { enqueueJob } from "../jobs/queue";
import { getPaymentProvider } from "../payments";
import type { PaymentProvider, ProviderEvent, RecurringPaymentInfo } from "../payments";

export type Subscription = typeof subscriptions.$inferSelect;
export type SubHandled = { note?: string; effects?: { slugs?: string[]; triggerJobs?: boolean } };

type Started = Extract<ProviderEvent, { kind: "subscription_started" }>;
type Paid = Extract<ProviderEvent, { kind: "recurring_paid" }>;

/** The donor behind a Stripe customer, found or made by email. A bad email never stops the money being recorded. */
async function donorFor(tx: Tx, orgId: string, customer: { email: string | null; name: string | null }): Promise<string | null> {
  if (!customer.email) return null;
  try {
    const { donor } = await findOrCreateDonorByEmailTx(tx, orgId, { name: (customer.name ?? customer.email).slice(0, 120), email: customer.email });
    return donor.id;
  } catch (e) {
    if (e instanceof Error && e.name === "ZodError") return null;
    throw e;
  }
}

/** A campaign id from metadata is only used when it belongs to this organisation. */
async function ownCampaign(tx: Tx, orgId: string, campaignId: string | null): Promise<{ id: string; slug: string } | null> {
  if (!campaignId || !/^[0-9a-f-]{36}$/i.test(campaignId)) return null;
  const [c] = await tx.select({ id: campaigns.id, slug: campaigns.slug }).from(campaigns).where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId))).limit(1);
  return c ?? null;
}

/**
 * The subscription row for a Stripe subscription, made on first sight. Both checkout.session.completed and the first
 * invoice.paid call this, in whichever order Stripe delivers them, so it is safe to call twice.
 */
async function ensureSubscription(
  tx: Tx, orgId: string, eventId: string,
  d: { stripeSubscriptionId: string; customerId: string; amountCents: number; interval: "month" | "year"; coverFees: boolean; campaignId: string | null; donorId: string | null },
): Promise<{ sub: Subscription } | { note: string }> {
  const [made] = await tx.insert(subscriptions).values({
    organizationId: orgId, donorId: d.donorId, campaignId: d.campaignId, stripeSubscriptionId: d.stripeSubscriptionId,
    stripeCustomerId: d.customerId, amountCents: d.amountCents, interval: d.interval, coverFees: d.coverFees,
  }).onConflictDoNothing({ target: subscriptions.stripeSubscriptionId }).returning();
  if (made) {
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: null, action: "subscription.created", entityType: "subscription", entityId: made.id,
      after: { amountCents: d.amountCents, interval: d.interval, coverFees: d.coverFees, stripeEventId: eventId },
    });
    return { sub: made };
  }
  const [existing] = await tx.select().from(subscriptions)
    .where(and(eq(subscriptions.organizationId, orgId), eq(subscriptions.stripeSubscriptionId, d.stripeSubscriptionId))).limit(1).for("update");
  if (!existing) return { note: "subscription belongs to another organisation" }; // the unique id exists, but not here
  if (!existing.donorId && d.donorId) {
    const [updated] = await tx.update(subscriptions).set({ donorId: d.donorId, updatedAt: new Date() }).where(eq(subscriptions.id, existing.id)).returning();
    return { sub: updated };
  }
  return { sub: existing };
}

export async function handleSubscriptionStarted(tx: Tx, orgId: string, e: Started): Promise<SubHandled> {
  if (!e.customerId || e.amountCents <= 0) return { note: "subscription without customer or amount" };
  const campaign = await ownCampaign(tx, orgId, e.campaignId);
  const donorId = await donorFor(tx, orgId, e.customer);
  const r = await ensureSubscription(tx, orgId, e.eventId, {
    stripeSubscriptionId: e.subscriptionId, customerId: e.customerId, amountCents: e.amountCents, interval: e.interval,
    coverFees: e.coverFees, campaignId: campaign?.id ?? null, donorId,
  });
  return "note" in r ? { note: r.note } : {};
}

/** One payment of a recurring gift: make the subscription if needed, then the gift. One invoice can never make two gifts. */
export async function handleRecurringPaid(tx: Tx, orgId: string, e: Paid, info: RecurringPaymentInfo): Promise<SubHandled> {
  if (!e.interval || !e.giftAmountCents || !e.customerId) return { note: "invoice is not a Syn recurring gift (no details on the subscription)" };
  const campaign = await ownCampaign(tx, orgId, e.campaignId);
  const donorId = await donorFor(tx, orgId, e.customer);
  const r = await ensureSubscription(tx, orgId, e.eventId, {
    stripeSubscriptionId: e.subscriptionId, customerId: e.customerId, amountCents: e.giftAmountCents, interval: e.interval,
    coverFees: e.coverFees, campaignId: campaign?.id ?? null, donorId,
  });
  if ("note" in r) return { note: r.note };
  const sub = r.sub;
  if (sub.status === "past_due") await tx.update(subscriptions).set({ status: "active", updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));

  // The money has been taken, so the gift is always recorded. If the amount is not what the donor agreed to,
  // the gift holds what was actually paid (and the fees are estimated from that).
  const q = quote(e.giftAmountCents, e.coverFees);
  const agreed = q.charge === e.amountPaidCents;
  const amountCents = agreed ? e.giftAmountCents : e.amountPaidCents;
  const coverFees = agreed ? e.coverFees : false;
  const estimate = agreed ? q : quote(e.amountPaidCents, false);
  const [gift] = await tx.insert(gifts).values({
    organizationId: orgId, donorId: sub.donorId ?? donorId, campaignId: sub.campaignId ?? campaign?.id ?? null,
    subscriptionId: sub.id, source: "online", status: "succeeded", paidAt: new Date(),
    amountCents, chargeCents: e.amountPaidCents, coverFees,
    feePlatformCents: info.platformFeeCents ?? estimate.platform,
    feeProcessingCents: info.processingFeeCents ?? estimate.processing,
    feeProcessingFinal: info.processingFeeCents !== null,
    stripeInvoice: e.invoiceId, stripePaymentIntent: info.paymentIntentId,
  }).onConflictDoNothing({ target: gifts.stripeInvoice }).returning();
  if (!gift) return { note: "this invoice is already recorded" };

  await writeAudit(tx, {
    organizationId: orgId, actorUserId: null, action: "gift.status_changed", entityType: "gift", entityId: gift.id,
    before: null, after: { status: "succeeded", subscriptionId: sub.id, stripeEventId: e.eventId },
  });
  await enqueueJob(tx, { type: "issue_receipt", organizationId: orgId, payload: { giftId: gift.id }, dedupeKey: `issue_receipt:${gift.id}` });
  const giftCampaign = await ownCampaign(tx, orgId, gift.campaignId);
  return {
    note: agreed ? undefined : "paid amount differs from the agreed amount; recorded as paid",
    effects: { slugs: giftCampaign ? [giftCampaign.slug] : [], triggerJobs: true },
  };
}

export async function handleRecurringPaymentFailed(tx: Tx, orgId: string, e: Extract<ProviderEvent, { kind: "recurring_payment_failed" }>): Promise<SubHandled> {
  const [sub] = await tx.select().from(subscriptions)
    .where(and(eq(subscriptions.organizationId, orgId), eq(subscriptions.stripeSubscriptionId, e.subscriptionId))).limit(1).for("update");
  if (!sub) return { note: "subscription not found" };
  if (sub.status !== "active") return { note: `subscription is ${sub.status}, left unchanged` };
  await tx.update(subscriptions).set({ status: "past_due", updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
  await writeAudit(tx, {
    organizationId: orgId, actorUserId: null, action: "subscription.past_due", entityType: "subscription", entityId: sub.id,
    before: { status: "active" }, after: { status: "past_due", stripeEventId: e.eventId },
  });
  return {};
}

export async function handleSubscriptionCanceled(tx: Tx, orgId: string, e: Extract<ProviderEvent, { kind: "subscription_canceled" }>): Promise<SubHandled> {
  const [sub] = await tx.select().from(subscriptions)
    .where(and(eq(subscriptions.organizationId, orgId), eq(subscriptions.stripeSubscriptionId, e.subscriptionId))).limit(1).for("update");
  if (!sub) return { note: "subscription not found" };
  if (sub.status === "canceled") return { note: "subscription already canceled" }; // staff cancelled it first, and that was audited
  await tx.update(subscriptions).set({ status: "canceled", canceledAt: new Date(), updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
  await writeAudit(tx, {
    organizationId: orgId, actorUserId: null, action: "subscription.canceled", entityType: "subscription", entityId: sub.id,
    before: { status: sub.status }, after: { status: "canceled", stripeEventId: e.eventId },
  });
  return {};
}

// ---------- staff screens ----------

export type SubscriptionRow = {
  id: string; donorId: string | null; donorName: string | null; campaignTitle: string | null; amountCents: number;
  interval: "month" | "year"; coverFees: boolean; status: Subscription["status"]; createdAt: Date; canceledAt: Date | null;
};

export async function listSubscriptions(orgId: string, filter: { donorId?: string } = {}): Promise<SubscriptionRow[]> {
  if (filter.donorId !== undefined && !z.uuid().safeParse(filter.donorId).success) return [];
  return withTenant(orgId, (tx) =>
    tx.select({
      id: subscriptions.id, donorId: subscriptions.donorId, donorName: donors.name, campaignTitle: campaigns.title,
      amountCents: subscriptions.amountCents, interval: subscriptions.interval, coverFees: subscriptions.coverFees,
      status: subscriptions.status, createdAt: subscriptions.createdAt, canceledAt: subscriptions.canceledAt,
    })
      .from(subscriptions)
      .leftJoin(donors, and(eq(donors.id, subscriptions.donorId), eq(donors.organizationId, orgId)))
      .leftJoin(campaigns, and(eq(campaigns.id, subscriptions.campaignId), eq(campaigns.organizationId, orgId)))
      .where(and(eq(subscriptions.organizationId, orgId), filter.donorId ? eq(subscriptions.donorId, filter.donorId) : undefined))
      .orderBy(desc(subscriptions.createdAt)).limit(200),
  );
}

/**
 * Cancel a recurring gift at Stripe, then mark it here and audit WHO did it. (The customer.subscription.deleted webhook that
 * follows finds it already cancelled and changes nothing.) Allowed on any plan: an organisation that drops to Free must still
 * be able to stop its donors being charged.
 */
export async function cancelSubscriptionAsStaff(
  orgId: string, actor: { userId: string }, id: string, provider: PaymentProvider = getPaymentProvider(),
): Promise<Subscription> {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Recurring gift not found");
  const { sub, acct } = await withTenant(orgId, async (tx) => {
    const [s] = await tx.select().from(subscriptions).where(and(eq(subscriptions.id, id), eq(subscriptions.organizationId, orgId))).limit(1);
    if (!s) throw new NotFoundError("Recurring gift not found");
    const [o] = await tx.select({ acct: organizations.stripeAccountId }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
    return { sub: s, acct: o?.acct ?? null };
  });
  if (sub.status === "canceled") throw new ConflictError("This recurring gift is already cancelled");
  if (!acct) throw new ConflictError("Stripe is not connected");

  await provider.cancelSubscription(sub.stripeSubscriptionId, acct); // slow call, no transaction open

  return withTenant(orgId, async (tx) => {
    const [locked] = await tx.select().from(subscriptions).where(and(eq(subscriptions.id, id), eq(subscriptions.organizationId, orgId))).limit(1).for("update");
    if (locked.status === "canceled") return locked; // the webhook got there first
    const [done] = await tx.update(subscriptions).set({ status: "canceled", canceledAt: new Date(), updatedAt: new Date() }).where(eq(subscriptions.id, id)).returning();
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actor.userId, action: "subscription.canceled", entityType: "subscription", entityId: id,
      before: { status: locked.status }, after: { status: "canceled" },
    });
    return done;
  });
}
