// The ONLY code that changes the status of an online gift (SDS 6.3, FR-027). Track B never calls this.
// The rules are one small pure function, so they can be tested without a database.
import { and, eq, inArray } from "drizzle-orm";
import { writeAudit } from "../audit";
import { gifts, giftStatuses } from "../db/schema";
import type { Tx } from "../db/tenant";

export type GiftStatus = (typeof giftStatuses)[number];
export type Transition = "paid" | "failed" | "expired" | "refunded";

/** What may happen to a gift in each state. Anything not listed is refused (returns null). */
const ALLOWED: Record<Transition, { from: readonly GiftStatus[]; to: GiftStatus }> = {
  // A donor can fail, retry on the same Checkout page and succeed, so failed and expired may still be paid.
  paid: { from: ["pending", "failed", "expired"], to: "succeeded" },
  failed: { from: ["pending"], to: "failed" },
  expired: { from: ["pending"], to: "expired" },
  refunded: { from: ["succeeded"], to: "refunded" },
};

export function nextStatus(current: GiftStatus, transition: Transition): GiftStatus | null {
  const rule = ALLOWED[transition];
  return rule.from.includes(current) ? rule.to : null;
}

export type PaidDetails = {
  stripeCheckoutSession: string;
  stripePaymentIntent: string | null;
  /** The real Stripe fee, when known. Null keeps the estimate made at checkout. */
  processingFeeCents: number | null;
  donorId: string | null;
};

/**
 * Moves one gift, inside the caller's transaction, and writes the audit entry in that same transaction
 * (FR-068: donation status changes). The UPDATE repeats the allowed starting states in its WHERE clause,
 * so even if two requests race, a gift can never leave a state it is not allowed to leave.
 * Returns true if the gift changed. The system acted, so the audit actor is null; the Stripe event id is kept.
 */
export async function applyTransition(
  tx: Tx, orgId: string, giftId: string, transition: Transition,
  ctx: { eventId: string; paid?: PaidDetails },
): Promise<boolean> {
  const rule = ALLOWED[transition];
  const paid = ctx.paid;
  const extra =
    transition === "paid" && paid
      ? {
          paidAt: new Date(),
          stripeCheckoutSession: paid.stripeCheckoutSession,
          ...(paid.stripePaymentIntent ? { stripePaymentIntent: paid.stripePaymentIntent } : {}),
          ...(paid.processingFeeCents !== null ? { feeProcessingCents: paid.processingFeeCents, feeProcessingFinal: true } : {}),
          ...(paid.donorId ? { donorId: paid.donorId } : {}),
        }
      : {};
  const [before] = await tx.select({ status: gifts.status }).from(gifts).where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId)));
  const rows = await tx
    .update(gifts)
    .set({ status: rule.to, ...extra })
    .where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId), inArray(gifts.status, [...rule.from])))
    .returning({ id: gifts.id });
  if (rows.length !== 1) return false;
  await writeAudit(tx, {
    organizationId: orgId, actorUserId: null, action: "gift.status_changed", entityType: "gift", entityId: giftId,
    before: { status: before?.status ?? null }, after: { status: rule.to, stripeEventId: ctx.eventId },
  });
  return true;
}
