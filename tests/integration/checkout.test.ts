import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { campaigns, gifts, organizations } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { archiveCampaign, createCampaign, getCampaignProgress, getPublicCampaignView, publishCampaign } from "../../src/server/campaigns/campaigns";
import {
  createPendingGift, getPublicGiftStatus, MAX_GIFT_CENTS, MIN_GIFT_CENTS, startPublicCheckout,
} from "../../src/server/gifts/online";
import type { CheckoutInput, PaymentProvider } from "../../src/server/payments/provider";
import { AppError } from "../../src/server/http/errors";
import { CASES } from "../fixtures/fee-cases";

const tag = `chk${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
let sessionCounter = 0;

async function mkOrg(opts: { connected?: boolean } = {}) {
  const connected = opts.connected ?? true;
  const [o] = await db
    .insert(organizations)
    .values({
      name: `Org ${tag} ${++n}`,
      slug: `${tag}-${n}`,
      stripeAccountId: connected ? `acct_${tag}_${n}` : null,
      stripeChargesEnabled: connected,
    })
    .returning();
  orgIds.push(o.id);
  return o;
}
async function mkLiveCampaign(orgId: string, extra: Record<string, unknown> = {}) {
  const c = await createCampaign(orgId, { title: `Drive ${tag}`, story: "Story.", suggestedAmountsCents: [2500, 5000], ...extra });
  await publishCampaign(orgId, c.id);
  return c;
}
const code = async (p: Promise<unknown>) => {
  try { await p; return "no error"; } catch (e) { return e instanceof AppError ? e.code : `other: ${(e as Error).name}`; }
};
const giftRows = (orgId: string) => withTenant(orgId, (tx) => tx.select().from(gifts).where(eq(gifts.organizationId, orgId)));

/** A fake payment provider: records what it was asked and never calls Stripe. */
function fakeProvider(behaviour: "ok" | "fail" = "ok") {
  const calls: CheckoutInput[] = [];
  const provider = {
    createCheckout: async (input: CheckoutInput) => {
      calls.push(input);
      if (behaviour === "fail") throw new Error("Stripe said: secret internal detail");
      return { url: `https://checkout.example/${input.giftId}`, providerRef: `cs_test_${++sessionCounter}_${tag}` };
    },
  } as unknown as PaymentProvider;
  return { provider, calls };
}

beforeAll(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(async () => {
  for (const id of orgIds) {
    await withTenant(id, async (tx) => {
      await tx.delete(gifts).where(eq(gifts.organizationId, id));
      await tx.delete(campaigns).where(eq(campaigns.organizationId, id));
    });
  }
  if (orgIds.length) await db.delete(organizations).where(inArray(organizations.id, orgIds));
  await pool.end();
});

describe("the pending gift matches the hand-checked fee table", () => {
  const allowed = CASES.filter(([gift]) => gift >= MIN_GIFT_CENTS && gift <= MAX_GIFT_CENTS);
  it("runs the 32 of the 40 cases that fall between $1 and $50,000 (the others are refused, tested below)", () => {
    expect(allowed.length).toBe(32);
  });

  it.each(allowed)("gift %i cents, cover=%s", async (gift, cover, charge, platform, processing) => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id);
    const g = await createPendingGift(org.id, c.id, { amountCents: gift, coverFees: cover });
    expect(g).toMatchObject({
      status: "pending", source: "online", amountCents: gift, coverFees: cover, chargeCents: charge,
      feePlatformCents: platform, feeProcessingCents: processing, feeProcessingFinal: false,
      campaignId: c.id, donorId: null, stripeCheckoutSession: null,
    });
  });

  it("$100 with no cover: the organisation nets 9,580; with cover the donor is charged 10,433", async () => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id);
    const a = await createPendingGift(org.id, c.id, { amountCents: 10000, coverFees: false });
    expect(a.chargeCents! - a.feePlatformCents - a.feeProcessingCents).toBe(9580);
    const b = await createPendingGift(org.id, c.id, { amountCents: 10000, coverFees: true });
    expect([b.chargeCents, b.feePlatformCents, b.feeProcessingCents]).toEqual([10433, 100, 333]);
    expect(b.chargeCents! - b.feePlatformCents - b.feeProcessingCents).toBe(10000);
  });
});

describe("what is refused", () => {
  it("a draft, archived or unknown campaign", async () => {
    const org = await mkOrg();
    const draft = await createCampaign(org.id, { title: `Draft ${tag}`, story: "s", suggestedAmountsCents: [2500] });
    expect(await code(createPendingGift(org.id, draft.id, { amountCents: 2500, coverFees: false }))).toBe("not_found");
    expect(await code(startPublicCheckout(draft.slug, { amountCents: 2500 }, fakeProvider().provider))).toBe("not_found");

    const live = await mkLiveCampaign(org.id);
    await archiveCampaign(org.id, live.id);
    expect(await code(createPendingGift(org.id, live.id, { amountCents: 2500, coverFees: false }))).toBe("not_found");
    expect(await code(startPublicCheckout(live.slug, { amountCents: 2500 }, fakeProvider().provider))).toBe("not_found");
    expect(await code(startPublicCheckout("no-such-campaign", { amountCents: 2500 }, fakeProvider().provider))).toBe("not_found");
    expect(await giftRows(org.id)).toHaveLength(0);
  });

  it("an organisation that cannot take payments yet (no account, or charges not enabled)", async () => {
    const none = await mkOrg({ connected: false });
    const c1 = await mkLiveCampaign(none.id);
    expect(await code(startPublicCheckout(c1.slug, { amountCents: 2500 }, fakeProvider().provider))).toBe("conflict");

    const pendingOnboarding = await mkOrg();
    await db.update(organizations).set({ stripeChargesEnabled: false }).where(eq(organizations.id, pendingOnboarding.id));
    const c2 = await mkLiveCampaign(pendingOnboarding.id);
    const fake = fakeProvider();
    expect(await code(startPublicCheckout(c2.slug, { amountCents: 2500 }, fake.provider))).toBe("conflict");
    expect(fake.calls).toHaveLength(0); // Stripe was never called
    expect(await giftRows(none.id)).toHaveLength(0);
    expect(await giftRows(pendingOnboarding.id)).toHaveLength(0);
  });

  it("another organisation's campaign id: nothing is created", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const theirs = await mkLiveCampaign(b.id);
    expect(await code(createPendingGift(a.id, theirs.id, { amountCents: 2500, coverFees: false }))).toBe("not_found");
    expect(await giftRows(a.id)).toHaveLength(0);
    expect(await giftRows(b.id)).toHaveLength(0);
  });

  it("amounts below $1, above the maximum, fractions of a cent, and covering fees when the campaign does not offer it", async () => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id);
    const fake = fakeProvider();
    for (const bad of [0, 50, 99, MAX_GIFT_CENTS + 1, -100, 10.5, Number.NaN, "100", null]) {
      await expect(startPublicCheckout(c.slug, { amountCents: bad }, fake.provider)).rejects.toMatchObject({ name: "ZodError" });
    }
    await expect(startPublicCheckout(c.slug, { amountCents: 2500, email: "not-an-email" }, fake.provider)).rejects.toMatchObject({ name: "ZodError" });
    await expect(startPublicCheckout(c.slug, {}, fake.provider)).rejects.toMatchObject({ name: "ZodError" });

    const noCover = await mkLiveCampaign(org.id, { allowCoverFees: false });
    expect(await code(startPublicCheckout(noCover.slug, { amountCents: 2500, coverFees: true }, fake.provider))).toBe("invalid");
    expect(fake.calls).toHaveLength(0);
    expect(await giftRows(org.id)).toHaveLength(0);
  });

  it("the limits are exactly $1 and $50,000", async () => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id);
    const fake = fakeProvider();
    await expect(startPublicCheckout(c.slug, { amountCents: MIN_GIFT_CENTS }, fake.provider)).resolves.toBeTruthy();
    await expect(startPublicCheckout(c.slug, { amountCents: MAX_GIFT_CENTS, coverFees: true }, fake.provider)).resolves.toBeTruthy();
  });
});

describe("starting a checkout", () => {
  it("creates the pending gift first, then the session, and saves the session id; never sets 'succeeded'", async () => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id);
    const fake = fakeProvider();
    const out = await startPublicCheckout(c.slug, { amountCents: 10000, coverFees: true, email: "Donor@Example.com" }, fake.provider, "https://syn.test");

    expect(out.url).toBe(`https://checkout.example/${out.giftId}`);
    const call = fake.calls[0];
    expect(call).toMatchObject({
      giftId: out.giftId, organizationId: org.id, stripeAccountId: org.stripeAccountId,
      chargeCents: 10433, applicationFeeCents: 100, currency: "usd", donorEmail: "donor@example.com",
      successUrl: `https://syn.test/c/${c.slug}/thanks?gift=${out.giftId}`,
      cancelUrl: `https://syn.test/c/${c.slug}`,
    });
    const [g] = await giftRows(org.id);
    expect(g).toMatchObject({ id: out.giftId, status: "pending", stripeCheckoutSession: expect.stringMatching(new RegExp(`^cs_test_\\d+_${tag}$`)), donorId: null, paidAt: null });
  });

  it("when Stripe fails: the gift becomes 'failed', the donor gets a plain error and no Stripe detail", async () => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id);
    const err = await startPublicCheckout(c.slug, { amountCents: 2500 }, fakeProvider("fail").provider).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("Could not start checkout");
    expect(err.message).not.toContain("secret");
    const [g] = await giftRows(org.id);
    expect(g.status).toBe("failed");
    expect(g.stripeCheckoutSession).toBeNull();
  });

  it("two donors at once get two separate gifts", async () => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id);
    const fake = fakeProvider();
    const [x, y] = await Promise.all([
      startPublicCheckout(c.slug, { amountCents: 2500 }, fake.provider),
      startPublicCheckout(c.slug, { amountCents: 5000 }, fake.provider),
    ]);
    expect(x.giftId).not.toBe(y.giftId);
    expect(await giftRows(org.id)).toHaveLength(2);
  });
});

describe("the public status lookup reveals nothing but the status", () => {
  it("returns just the status text of a gift, and the table itself is not readable without an organisation", async () => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id);
    const { giftId } = await startPublicCheckout(c.slug, { amountCents: 2500 }, fakeProvider().provider);
    const status = await getPublicGiftStatus(giftId);
    expect(status).toBe("pending");
    expect(typeof status).toBe("string");
    // outside withTenant the gifts table shows no rows at all...
    expect(await db.select().from(gifts).where(eq(gifts.id, giftId))).toHaveLength(0);
    // ...so the status function is the only way in.
  });

  it("unknown and malformed ids are 'not found'", async () => {
    expect(await code(getPublicGiftStatus("00000000-0000-4000-8000-000000000000"))).toBe("not_found");
    expect(await code(getPublicGiftStatus("not-a-uuid"))).toBe("not_found");
    expect(await code(getPublicGiftStatus("'; select 1; --"))).toBe("not_found");
  });
});

describe("campaign progress counts succeeded gifts only", () => {
  it("sums amount_cents and counts donors over succeeded gifts of this campaign", async () => {
    const org = await mkOrg();
    const c = await mkLiveCampaign(org.id, { goalCents: 100000 });
    const other = await mkLiveCampaign(org.id);
    const mk = (status: "succeeded" | "pending" | "failed" | "expired" | "refunded" | "voided", amountCents: number, campaignId = c.id) =>
      withTenant(org.id, (tx) =>
        tx.insert(gifts).values({ organizationId: org.id, campaignId, source: "online", status, amountCents, chargeCents: amountCents }),
      );

    expect(await getCampaignProgress(c.id)).toEqual({ raisedCents: 0, goalCents: 100000, donorCount: 0 });
    await mk("succeeded", 2500);
    await mk("succeeded", 5000);
    for (const s of ["pending", "failed", "expired", "refunded", "voided"] as const) await mk(s, 7777);
    await mk("succeeded", 99999, other.id); // another campaign of the same organisation

    expect(await getCampaignProgress(c.id)).toEqual({ raisedCents: 7500, goalCents: 100000, donorCount: 2 });
    const view = await getPublicCampaignView(c.slug);
    expect(view?.progress.raisedCents).toBe(7500);
  });

  it("does not mix organisations, and is not available for a draft or archived campaign", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const ca = await mkLiveCampaign(a.id);
    await mkLiveCampaign(b.id);
    await withTenant(b.id, (tx) =>
      tx.insert(gifts).values({ organizationId: b.id, source: "online", status: "succeeded", amountCents: 5000 }),
    );
    expect((await getCampaignProgress(ca.id)).raisedCents).toBe(0);
    await archiveCampaign(a.id, ca.id);
    expect(await code(getCampaignProgress(ca.id))).toBe("not_found");
  });
});
