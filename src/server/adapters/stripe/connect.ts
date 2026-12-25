// Stripe Connect onboarding (Express accounts). Only the adapter knows about Stripe types.
import { getStripe } from "./client";

/** Create the organisation's Express account (test mode). Returns its id, "acct_...". */
export async function createConnectedAccount(organizationId: string): Promise<string> {
  const account = await getStripe().accounts.create({
    type: "express",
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
