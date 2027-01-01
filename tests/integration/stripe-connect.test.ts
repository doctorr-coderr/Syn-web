import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { organizations } from "../../src/server/db/schema";

// Stripe is replaced by stand-ins: we test Syn's own logic, not Stripe.
const createConnectedAccount = vi.fn();
const createOnboardingLink = vi.fn();
vi.mock("../../src/server/adapters/stripe/connect", () => ({
  createConnectedAccount: (...a: unknown[]) => createConnectedAccount(...a),
  createOnboardingLink: (...a: unknown[]) => createOnboardingLink(...a),
}));

import { createConnectLink, getStripeConnectStatus } from "../../src/server/org/stripe-connect";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `con${Date.now()}`;
const ids: string[] = [];
let n = 0;
async function mkOrg(values: Partial<typeof organizations.$inferInsert> = {}) {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, ...values }).returning();
  ids.push(o.id);
  return o;
}

beforeEach(() => {
  createConnectedAccount.mockReset();
  createOnboardingLink.mockReset();
  createOnboardingLink.mockResolvedValue("https://connect.stripe.com/setup/e/abc");
});
afterAll(async () => {
  await purgeOrganisations(ids); // creating the Stripe link writes an audit entry, which only the owner role can delete
  await closeOwnerPool();
  await pool.end();
});

describe("Connect Stripe", () => {
  it("creates the Stripe account once, saves it, and returns the onboarding link", async () => {
    const org = await mkOrg();
    createConnectedAccount.mockResolvedValue(`acct_${tag}_1`);
    expect(await getStripeConnectStatus(org.id)).toBe("not_connected");

    const url = await createConnectLink(org.id, "https://syn.test");
    expect(url).toBe("https://connect.stripe.com/setup/e/abc");
    expect(createConnectedAccount).toHaveBeenCalledWith(org.id);
    expect(createOnboardingLink).toHaveBeenCalledWith(`acct_${tag}_1`, "https://syn.test/settings?stripe=return", "https://syn.test/settings?stripe=refresh");
    const [saved] = await db.select().from(organizations).where(eq(organizations.id, org.id));
    expect(saved.stripeAccountId).toBe(`acct_${tag}_1`);
    expect(await getStripeConnectStatus(org.id)).toBe("onboarding");
  });

  it("clicking again reuses the same account instead of making another", async () => {
    const org = await mkOrg({ stripeAccountId: `acct_${tag}_existing` });
    await createConnectLink(org.id);
    expect(createConnectedAccount).not.toHaveBeenCalled();
    expect(createOnboardingLink.mock.calls[0][0]).toBe(`acct_${tag}_existing`);
  });

  it("two clicks at the same moment end with ONE saved account that both use", async () => {
    const org = await mkOrg();
    createConnectedAccount.mockResolvedValueOnce(`acct_${tag}_first`).mockResolvedValueOnce(`acct_${tag}_second`);
    await Promise.all([createConnectLink(org.id), createConnectLink(org.id)]);
    const [saved] = await db.select().from(organizations).where(eq(organizations.id, org.id));
    expect([`acct_${tag}_first`, `acct_${tag}_second`]).toContain(saved.stripeAccountId);
    const used = createOnboardingLink.mock.calls.map((c) => c[0]);
    expect(new Set(used).size).toBe(1);
    expect(used[0]).toBe(saved.stripeAccountId);
  });

  it("'connected' comes only from stripe_charges_enabled, which only the webhook sets", async () => {
    const org = await mkOrg({ stripeAccountId: `acct_${tag}_ok` });
    expect(await getStripeConnectStatus(org.id)).toBe("onboarding");
    await db.update(organizations).set({ stripeChargesEnabled: true }).where(eq(organizations.id, org.id));
    expect(await getStripeConnectStatus(org.id)).toBe("connected");
  });

  it("an unknown organisation is 'not found'", async () => {
    await expect(createConnectLink("00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ code: "not_found" });
  });
});
