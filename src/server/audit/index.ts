// The audit trail (FR-067, FR-068, SDS section 9). Every change that must be accountable calls
// writeAudit INSIDE the same transaction as the change, so the two are saved together or not at all:
// there is never a change without its entry, or an entry for a change that was rolled back.
import { auditLog } from "../db/schema";
import type { Tx } from "../db/tenant";

/** The names used so far. Add yours here, as "thing.verb", when a phase needs one. */
export const AUDIT_ACTIONS = [
  "gift.offline_recorded",
  "gift.offline_edited",
  "gift.voided",
  "gift.status_changed", // online gifts, changed by a verified webhook
  "receipt.issued",
  "receipt.reissued",
  "campaign.published",
  "campaign.archived",
  "team.role_changed",
  "team.invited",
  "team.deactivated",
  "auth.sign_in",
  "auth.sign_in_failed",
  "import.run",
  "import.undone",
  "tier.changed",
  "gift.refund_requested", // a refund was asked of Stripe; the status changes when the webhook arrives
  "subscription.created",
  "subscription.past_due",
  "subscription.canceled",
  "domain.added",
  "domain.verified",
  "domain.removed",
  "api_key.created",
  "api_key.revoked",
  "org.settings_changed", // legal name, address, tax ID
  "auth.sign_out",
  "team.reactivated",
  "team.invitation_revoked",
  "message.sent", // a batch of messages was queued for sending
  "message.template_saved",
  "event.created",
  "event.published",
  "event.cancelled",
  "event.registered",
  "event.checked_in",
  "donor.unsubscribed",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditEntry = {
  organizationId: string;
  /** The signed-in user, or null when the system acted (a webhook, a background job). */
  actorUserId: string | null;
  action: AuditAction;
  entityType: "gift" | "campaign" | "receipt" | "user" | "invitation" | "import" | "organization" | "subscription" | "api_key" | "domain" | "message_batch" | "message_template" | "event" | "event_registration" | "donor";
  entityId?: string | null;
  /** The values before the change. Plain JSON, never secrets (no password hashes, tokens, card data). */
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  /** The reason a person typed, where one is required (voiding, editing a gift). */
  reason?: string | null;
};

export async function writeAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    organizationId: entry.organizationId,
    actorUserId: entry.actorUserId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
    reason: entry.reason ?? null,
  });
}
