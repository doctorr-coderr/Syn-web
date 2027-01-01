// Connect Stripe: gives the organisation a Stripe Express account and an onboarding link.
// Whether it can take payments is NOT decided here or in the browser: Track A's account.updated
// webhook sets organizations.stripe_charges_enabled (FR-025).
import { and, eq, isNull } from "drizzle-orm";
import { createConnectedAccount, createOnboardingLink } from "../adapters/stripe/connect";
import { writeAudit } from "../audit";
import { db } from "../db/client";
import { organizations } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { NotFoundError } from "../http/errors";

export type StripeConnectStatus = "not_connected" | "onboarding" | "connected";

export async function getStripeConnectStatus(orgId: string): Promise<StripeConnectStatus> {
  const [org] = await db
    .select({ id: organizations.id, acct: organizations.stripeAccountId, enabled: organizations.stripeChargesEnabled })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (!org) throw new NotFoundError("Organisation not found");
  if (!org.acct) return "not_connected";
  return org.enabled ? "connected" : "onboarding";
}

export async function createConnectLink(orgId: string, appUrl = process.env.APP_URL ?? "http://localhost:3000", actorId: string | null = null): Promise<string> {
  const [org] = await db
    .select({ acct: organizations.stripeAccountId })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (!org) throw new NotFoundError("Organisation not found");

  let accountId = org.acct;
  if (!accountId) {
    // Slow Stripe call first, then a guarded save: if two people click at once, only the first save wins
    // and both use the winner's account (the other new account is simply left unused in test mode).
    const created = await createConnectedAccount(orgId);
    const [saved] = await withTenant(orgId, async (tx) => {
      const rows = await tx
        .update(organizations)
        .set({ stripeAccountId: created })
        .where(and(eq(organizations.id, orgId), isNull(organizations.stripeAccountId)))
        .returning({ acct: organizations.stripeAccountId });
      // Only the request that really created the link writes the entry. The account id itself is not written.
      if (rows.length) {
        await writeAudit(tx, {
          organizationId: orgId, actorUserId: actorId, action: "org.settings_changed", entityType: "organization", entityId: orgId,
          before: { stripeConnection: "not_connected" }, after: { stripeConnection: "onboarding" },
        });
      }
      return rows;
    });
    if (saved?.acct) {
      accountId = saved.acct;
    } else {
      const [again] = await db.select({ acct: organizations.stripeAccountId }).from(organizations).where(eq(organizations.id, orgId));
      accountId = again?.acct ?? created;
    }
  }
  return createOnboardingLink(accountId, `${appUrl}/settings?stripe=return`, `${appUrl}/settings?stripe=refresh`);
}

/**
 * The account.updated webhook sets whether the account can take payments. Called inside the webhook's transaction:
 * the status change and its audit entry are saved together, and an event that changes nothing writes nothing.
 * Returns false when no organisation has this Stripe account.
 */
export async function applyAccountUpdate(tx: Tx, orgId: string, accountId: string, chargesEnabled: boolean): Promise<boolean> {
  const [org] = await tx
    .select({ id: organizations.id, enabled: organizations.stripeChargesEnabled })
    .from(organizations)
    .where(and(eq(organizations.id, orgId), eq(organizations.stripeAccountId, accountId)))
    .for("update").limit(1);
  if (!org) return false;
  await tx.update(organizations).set({ stripeChargesEnabled: chargesEnabled }).where(eq(organizations.id, orgId));
  if (org.enabled !== chargesEnabled) {
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: null, action: "org.settings_changed", entityType: "organization", entityId: orgId,
      before: { stripeConnection: org.enabled ? "connected" : "onboarding" }, after: { stripeConnection: chargesEnabled ? "connected" : "onboarding" },
    });
  }
  return true;
}
