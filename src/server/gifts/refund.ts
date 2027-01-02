// Refunding an online gift (Phase 7, Track A).
//
// This asks Stripe to refund; it does NOT change the gift. The gift becomes `refunded` only when the charge.refunded
// webhook arrives (applyTransition in status.ts is still the single place that changes an online gift's status), so the
// totals can never drop for a refund that Stripe did not make.
//
// Double clicks: the same idempotency key (`refund:<giftId>`) makes Stripe return the same refund, and the
// gift.refund_requested audit entry makes a later request a clear 409 instead of a second call.
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "../audit";
import { auditLog, gifts, organizations } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";
import { getPaymentProvider } from "../payments";
import type { PaymentProvider } from "../payments";

const reasonSchema = z
  .string({ error: "Give a reason for the refund" })
  .trim()
  .min(3, { error: "Give a reason of at least 3 characters" })
  .max(500, { error: "The reason is too long" });

async function refundRequested(tx: Tx, orgId: string, giftId: string): Promise<boolean> {
  const rows = await tx.select({ id: auditLog.id }).from(auditLog)
    .where(and(eq(auditLog.organizationId, orgId), eq(auditLog.entityType, "gift"), eq(auditLog.entityId, giftId), eq(auditLog.action, "gift.refund_requested"))).limit(1);
  return rows.length > 0;
}

/** For the gift page: has a refund been asked for, so the screen can say "Refund requested" while it waits for Stripe? */
export async function hasRefundRequest(orgId: string, giftId: string): Promise<boolean> {
  return withTenant(orgId, (tx) => refundRequested(tx, orgId, giftId));
}

export async function requestRefund(
  orgId: string, actor: { userId: string }, giftId: string, rawReason: unknown, provider: PaymentProvider = getPaymentProvider(),
): Promise<{ giftId: string }> {
  const reason = reasonSchema.safeParse(rawReason);
  if (!reason.success) throw new InvalidError(reason.error.issues[0].message, { reason: reason.error.issues[0].message });

  if (!z.uuid().safeParse(giftId).success) throw new NotFoundError("Gift not found");
  const { gift, acct, already } = await withTenant(orgId, async (tx) => {
    const [g] = await tx.select().from(gifts).where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId))).limit(1);
    if (!g) throw new NotFoundError("Gift not found"); // 404 for another organisation's gift as well
    const [o] = await tx.select({ acct: organizations.stripeAccountId }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
    return { gift: g, acct: o?.acct ?? null, already: await refundRequested(tx, orgId, giftId) };
  });

  if (gift.source !== "online") throw new InvalidError("Only online gifts are refunded. Offline and imported gifts are voided instead.");
  if (gift.status === "refunded") throw new ConflictError("This gift has already been refunded");
  if (gift.status !== "succeeded") throw new ConflictError(`A ${gift.status} gift cannot be refunded`);
  if (!gift.stripePaymentIntent || !acct) throw new ConflictError("This gift has no Stripe payment to refund");
  if (already) throw new ConflictError("A refund has already been requested for this gift. It shows as refunded when Stripe confirms it.");

  // Slow call to Stripe: no transaction is open.
  await provider.refund({ paymentIntentId: gift.stripePaymentIntent, stripeAccountId: acct, idempotencyKey: `refund:${gift.id}`, giftId: gift.id });

  await withTenant(orgId, async (tx) => {
    await tx.select({ id: gifts.id }).from(gifts).where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId))).for("update");
    if (await refundRequested(tx, orgId, giftId)) return; // a second click got here first
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actor.userId, action: "gift.refund_requested", entityType: "gift", entityId: giftId,
      before: { status: gift.status }, after: { amountCents: gift.amountCents }, reason: reason.data,
    });
  });
  return { giftId };
}
