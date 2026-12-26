// Stripe Connect onboarding (Express accounts). Only the adapter knows about Stripe types.
import { getStripe } from "./client";

/**
 * Create the organisation's connected account (test mode). Returns its id, "acct_...".
 *
 * Stripe no longer lets a platform that carries the chargeback risk create accounts with the old
 * `type: "express"` field. The same account is described with `controller` settings instead:
 *  - the organisation uses the simple Express dashboard,
 *  - the ORGANISATION pays Stripe's card fees (BR-03), which is how direct charges work (SDS D-04),
 *  - STRIPE carries the chargeback risk, and collects the identity checks.
 * This is still Accounts v1 (the project's Stripe sandbox has "Accounts v1 support" switched on).
 * Moving to Accounts v2 before any real launch is a known follow-up.
 */
export async function createConnectedAccount(organizationId: string): Promise<string> {
  const account = await getStripe().accounts.create({
    controller: {
      stripe_dashboard: { type: "express" },
      fees: { payer: "account" },
      losses: { payments: "stripe" },
      requirement_collection: "stripe",
    },
    capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
    metadata: { org_id: organizationId },
  });
  return account.id;
}

/** A one-time link to Stripe's hosted onboarding for this account. */
export async function createOnboardingLink(accountId: string, returnUrl: string, refreshUrl: string): Promise<string> {
  const link = await getStripe().accountLinks.create({
    account: accountId,
    type: "account_onboarding",
    return_url: returnUrl,
    refresh_url: refreshUrl,
  });
  return link.url;
}
