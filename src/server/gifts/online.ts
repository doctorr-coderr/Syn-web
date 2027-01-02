// Online gifts, donor side (Phase 4, Track B).
//
// Order of events (contract point 2): create the gift as `pending` with every number from quote(),
// create the Stripe Checkout session, save the session id on the gift. If Stripe fails, the gift is
// set to `failed` and the donor sees an error. This file NEVER sets a gift to `succeeded`: only the
// verified webhook does (FR-027, contract point 3).
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { campaigns, gifts, organizations } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { quote } from "../fees";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";
import { getPaymentProvider } from "../payments";
import { requireFeature } from "../tiers/features";
import type { PaymentProvider } from "../payments";

export const MIN_GIFT_CENTS = 100; // $1
export const MAX_GIFT_CENTS = 5_000_000; // $50,000 (test-mode release)

export type Gift = typeof gifts.$inferSelect;

export const startCheckoutSchema = z.object({
  amountCents: z
    .number({ error: "Enter an amount" })
    .int({ error: "The amount must be whole cents" })
    .min(MIN_GIFT_CENTS, { error: "The smallest gift is $1" })
    .max(MAX_GIFT_CENTS, { error: "The largest online gift is $50,000" }),
  coverFees: z.boolean().default(false),
  // Phase 7: "month" and "year" make it a recurring gift (a Plus feature).
  frequency: z.enum(["once", "month", "year"], { error: "Choose once, monthly or yearly" }).default("once"),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: "Enter a valid email address" }))
    .optional()
    .or(z.literal("").transform(() => undefined)),
});

export type StartCheckoutInput = z.input<typeof startCheckoutSchema>;

/**
 * The checks every online gift needs, one-time or recurring: the campaign belongs to the organisation and is published,
 * the organisation can take payments, and covering fees is only offered where the campaign allows it.
 */
async function assertCanTakeGift(tx: Tx, orgId: string, campaignId: string, coverFees: boolean): Promise<void> {
  const [campaign] = await tx
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId), eq(campaigns.status, "published")))
    .limit(1);
  if (!campaign) throw new NotFoundError("Campaign not found");

  const [org] = await tx
    .select({ acct: organizations.stripeAccountId, enabled: organizations.stripeChargesEnabled })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (!org?.acct || !org.enabled) {
    throw new ConflictError("This organisation cannot accept online gifts yet");
  }

  if (coverFees && !campaign.allowCoverFees) {
    throw new InvalidError("This campaign does not offer covering the fees", {
      coverFees: "This campaign does not offer covering the fees",
    });
  }
}

/**
 * Create the pending gift. Everything is checked against the organisation: the campaign must belong
 * to it and be published, and the organisation must be able to take payments. The database does not
 * check that a gift's campaign belongs to the gift's organisation, so this code does (and a test proves it).
 */
export async function createPendingGift(
  orgId: string,
  campaignId: string,
  input: { amountCents: number; coverFees: boolean },
): Promise<Gift> {
  return withTenant(orgId, async (tx) => {
    await assertCanTakeGift(tx, orgId, campaignId, input.coverFees);

    const q = quote(input.amountCents, input.coverFees); // the only source of fee numbers
    const [gift] = await tx
      .insert(gifts)
      .values({
        organizationId: orgId,
        campaignId,
        source: "online",
        status: "pending",
        amountCents: input.amountCents,
        chargeCents: q.charge,
        coverFees: input.coverFees,
        feePlatformCents: q.platform, // exact: also sent to Stripe as the application fee
        feeProcessingCents: q.processing, // estimate, replaced by the real fee when the webhook confirms
        feeProcessingFinal: false,
      })
      .returning();
    return gift;
  });
}

/** Who owns a published campaign and where its money goes. Runs before any organisation is known. */
async function findCheckoutTarget(slug: string) {
  const [row] = await db
    .select({
      campaignId: campaigns.id,
      orgId: campaigns.organizationId,
      title: campaigns.title,
      orgName: organizations.name,
      acct: organizations.stripeAccountId,
    })
    .from(campaigns)
    .innerJoin(organizations, eq(organizations.id, campaigns.organizationId))
    .where(and(eq(campaigns.slug, slug), eq(campaigns.status, "published")))
    .limit(1);
  return row ?? null;
}

async function markFailedIfPending(orgId: string, giftId: string) {
  await withTenant(orgId, (tx) =>
    tx
      .update(gifts)
      .set({ status: "failed" })
      .where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId), eq(gifts.status, "pending"))),
  );
}

/**
 * The public "Give" button: validate, create the pending gift, create the Stripe Checkout session.
 * Returns where to send the donor and the gift id.
 */
export async function startPublicCheckout(
  slug: string,
  rawInput: StartCheckoutInput | unknown,
  provider: PaymentProvider = getPaymentProvider(),
  appUrl = process.env.APP_URL ?? "http://localhost:3000",
): Promise<{ url: string; giftId: string | null }> {
  const input = startCheckoutSchema.parse(rawInput);
  const target = await findCheckoutTarget(slug);
  if (!target) throw new NotFoundError("Campaign not found"); // unknown, draft and archived look the same

  if (input.frequency !== "once") return startRecurringCheckout(slug, target, input, input.frequency, provider, appUrl);

  const gift = await createPendingGift(target.orgId, target.campaignId, input);

  let session: { url: string; providerRef: string };
  try {
    // Slow call to Stripe: no database transaction is open here.
    session = await provider.createCheckout({
      giftId: gift.id,
      organizationId: target.orgId,
      stripeAccountId: target.acct!, // createPendingGift refused organisations without one
      chargeCents: gift.chargeCents!,
      applicationFeeCents: gift.feePlatformCents,
      currency: gift.currency,
      description: `Gift to ${target.orgName}: ${target.title}`,
      successUrl: `${appUrl}/c/${slug}/thanks?gift=${gift.id}`,
      cancelUrl: `${appUrl}/c/${slug}`,
      donorEmail: input.email,
    });
  } catch (e) {
    await markFailedIfPending(target.orgId, gift.id);
    // Do not pass Stripe's message to the donor. The route answers a plain 500.
    console.error("Checkout could not be created:", e instanceof Error ? e.name : typeof e);
    throw new Error("Could not start checkout");
  }

  await withTenant(target.orgId, (tx) =>
    tx
      .update(gifts)
      .set({ stripeCheckoutSession: session.providerRef })
      .where(and(eq(gifts.id, gift.id), eq(gifts.organizationId, target.orgId))),
  );
  return { url: session.url, giftId: gift.id };
}

/**
 * A monthly or yearly gift (Plus). No pending gift is made: Stripe takes the first payment on its own page, and each payment
 * becomes a gift when its invoice.paid webhook arrives. The donor comes back to a page that says the gift is set up.
 */
async function startRecurringCheckout(
  slug: string,
  target: NonNullable<Awaited<ReturnType<typeof findCheckoutTarget>>>,
  input: z.output<typeof startCheckoutSchema>,
  interval: "month" | "year",
  provider: PaymentProvider,
  appUrl: string,
): Promise<{ url: string; giftId: null }> {
  await requireFeature(target.orgId, "recurring");
  await withTenant(target.orgId, (tx) => assertCanTakeGift(tx, target.orgId, target.campaignId, input.coverFees));
  const q = quote(input.amountCents, input.coverFees);
  try {
    const session = await provider.createCheckout({
      organizationId: target.orgId,
      stripeAccountId: target.acct!, // assertCanTakeGift refused organisations without one
      chargeCents: q.charge,
      applicationFeeCents: q.platform,
      currency: "usd",
      description: `${interval === "month" ? "Monthly" : "Yearly"} gift to ${target.orgName}: ${target.title}`,
      successUrl: `${appUrl}/c/${slug}/thanks?recurring=1`,
      cancelUrl: `${appUrl}/c/${slug}`,
      donorEmail: input.email,
      recurring: { interval },
      campaignId: target.campaignId,
      giftAmountCents: input.amountCents,
      coverFees: input.coverFees,
    });
    return { url: session.url, giftId: null };
  } catch (e) {
    console.error("Recurring checkout could not be created:", e instanceof Error ? e.name : typeof e);
    throw new Error("Could not start checkout");
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * For the thank-you page. Returns ONLY the status text, through the database function
 * public_gift_status(), which is the one allowed way around row-level security. Unknown ids are 404.
 */
export async function getPublicGiftStatus(giftId: string): Promise<string> {
  if (!UUID.test(giftId)) throw new NotFoundError("Gift not found");
  const result = await db.execute(sql`select public_gift_status(${giftId}::uuid) as status`);
  const status = (result.rows[0] as { status: string | null } | undefined)?.status;
  if (!status) throw new NotFoundError("Gift not found");
  return status;
}
