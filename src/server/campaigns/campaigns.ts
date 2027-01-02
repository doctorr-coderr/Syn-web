// Campaign services (Phase 3, Track B). Every function takes the organisation id first and runs
// inside withTenant, except getPublishedCampaignBySlug, which serves the public page.
//
// IMPORTANT: the campaigns table has TWO row-level-security policies. One keeps organisations apart;
// the other lets anyone READ published rows (the public page runs before any organisation is known).
// Postgres combines policies with "or", so inside withTenant(A) a plain select ALSO returns other
// organisations' published campaigns. That is why every staff query below filters by organization_id
// in code. Do not remove those filters.
import { hasFeature } from "../tiers/features";
import { randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db/client";
import { campaigns, gifts, organizations } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { writeAudit } from "../audit";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";
import { isRaised } from "../reports/rules";
import {
  createCampaignSchema, slugSchema, updateCampaignSchema,
  type CreateCampaignInput, type UpdateCampaignInput,
} from "./schemas";

export type Campaign = typeof campaigns.$inferSelect;

/** What the public page may know. No organisation id, no internal fields. Safe to cache and serialise. */
export type PublicCampaign = {
  id: string;
  slug: string;
  title: string;
  story: string;
  goalCents: number;
  suggestedAmountsCents: number[];
  allowCoverFees: boolean;
  organizationName: string;
  /** Phase 7: the organisation's plan includes recurring gifts, so the form may offer monthly and yearly. */
  recurringEnabled: boolean;
};

export type CampaignProgress = { raisedCents: number; goalCents: number; donorCount: number };

/** "Clean Water for Hope!" -> "clean-water-for-hope". Never empty. */
export function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // drop the accent marks NFKD split off ("é" -> "e")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");
  return slug.length >= 3 ? slug : slug ? `${slug}-campaign` : "campaign";
}

function isUniqueViolation(e: unknown): boolean {
  const code = (x: unknown) => (typeof x === "object" && x !== null ? (x as { code?: unknown }).code : undefined);
  return code(e) === "23505" || code((e as { cause?: unknown } | null)?.cause) === "23505";
}

/** The rule for going live: a title, a story and at least one suggested amount. The goal may be 0. */
function assertPublishable(c: Pick<Campaign, "title" | "story" | "suggestedAmountsCents">) {
  const fields: Record<string, string> = {};
  if (!c.title.trim()) fields.title = "Add a title before publishing";
  if (!c.story.trim()) fields.story = "Add a story before publishing";
  if (c.suggestedAmountsCents.length === 0) fields.suggestedAmountsCents = "Add at least one suggested amount before publishing";
  if (Object.keys(fields).length > 0) throw new InvalidError("This campaign is not ready to publish", fields);
}

async function loadOwn(tx: Tx, orgId: string, id: string, forUpdate = false): Promise<Campaign> {
  const q = tx.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.organizationId, orgId))).limit(1);
  const [row] = forUpdate ? await q.for("update") : await q;
  if (!row) throw new NotFoundError("Campaign not found"); // 404, never 403, so ids of other organisations are not revealed
  return row;
}

export async function createCampaign(orgId: string, input: CreateCampaignInput | unknown): Promise<Campaign> {
  const data = createCampaignSchema.parse(input);
  return withTenant(orgId, async (tx) => {
    const base = slugifyTitle(data.title);
    // The slug is unique across ALL organisations, including ones this organisation cannot see,
    // so we let the unique index decide and try again with a short suffix.
    for (let attempt = 0; attempt < 6; attempt++) {
      const slug = attempt === 0 ? base : `${base.slice(0, 50)}-${randomBytes(2).toString("hex")}`;
      const [row] = await tx
        .insert(campaigns)
        .values({ organizationId: orgId, slug, ...data })
        .onConflictDoNothing({ target: campaigns.slug })
        .returning();
      if (row) return row;
    }
    throw new ConflictError("Could not create a unique address for this campaign. Try again.");
  });
}

export async function listCampaigns(orgId: string): Promise<Campaign[]> {
  return withTenant(orgId, (tx) =>
    tx.select().from(campaigns).where(eq(campaigns.organizationId, orgId)).orderBy(desc(campaigns.createdAt)),
  );
}

export async function getCampaign(orgId: string, id: string): Promise<Campaign> {
  return withTenant(orgId, (tx) => loadOwn(tx, orgId, id));
}

/** Returns the saved campaign and the address it had before (they differ only if a draft's address was edited). */
export async function updateCampaign(
  orgId: string, id: string, input: UpdateCampaignInput | unknown,
): Promise<{ campaign: Campaign; previousSlug: string }> {
  const patch = updateCampaignSchema.parse(input);
  try {
    return await withTenant(orgId, async (tx) => {
      const current = await loadOwn(tx, orgId, id, true);
      if (patch.slug !== undefined && patch.slug !== current.slug && current.publishedAt) {
        throw new ConflictError("The address cannot change after the campaign has been published", {
          slug: "The address cannot change after publishing",
        });
      }
      const next = { ...current, ...patch };
      if (current.status === "published") assertPublishable(next); // a live campaign may not be emptied out
      const [row] = await tx
        .update(campaigns)
        .set(patch)
        .where(and(eq(campaigns.id, id), eq(campaigns.organizationId, orgId)))
        .returning();
      return { campaign: row, previousSlug: current.slug };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("That address is already taken", { slug: "That address is already taken" });
    throw e;
  }
}

async function setStatus(orgId: string, id: string, status: "published" | "archived", actorUserId: string | null): Promise<Campaign> {
  return withTenant(orgId, async (tx) => {
    const current = await loadOwn(tx, orgId, id, true);
    if (status === "published") assertPublishable(current);
    const [row] = await tx
      .update(campaigns)
      .set({ status, publishedAt: status === "published" ? (current.publishedAt ?? new Date()) : current.publishedAt })
      .where(and(eq(campaigns.id, id), eq(campaigns.organizationId, orgId)))
      .returning();
    // FR-068: publish and unpublish are on the audit trail, saved in the same transaction as the change.
    await writeAudit(tx, {
      organizationId: orgId, actorUserId, action: status === "published" ? "campaign.published" : "campaign.archived",
      entityType: "campaign", entityId: id, before: { status: current.status }, after: { status: row.status, slug: row.slug },
    });
    return row;
  });
}

/** actorUserId: the signed-in user. Routes pass it; it is null only for work done by the system. */
export const publishCampaign = (orgId: string, id: string, actorUserId: string | null = null) => setStatus(orgId, id, "published", actorUserId);
export const archiveCampaign = (orgId: string, id: string, actorUserId: string | null = null) => setStatus(orgId, id, "archived", actorUserId);

/**
 * For the public page: a published campaign by its address, or null. Runs WITHOUT withTenant, because
 * nobody is signed in. Row-level security lets this connection read published rows only.
 * Draft, archived and unknown addresses all give null, so the page answers 404 for each.
 */
export async function getPublishedCampaignBySlug(slug: string): Promise<PublicCampaign | null> {
  if (!slugSchema.safeParse(slug).success) return null;
  const [row] = await db
    .select({
      id: campaigns.id, slug: campaigns.slug, title: campaigns.title, story: campaigns.story,
      goalCents: campaigns.goalCents, suggestedAmountsCents: campaigns.suggestedAmountsCents,
      allowCoverFees: campaigns.allowCoverFees, organizationName: organizations.name, tier: organizations.tier,
    })
    .from(campaigns)
    .innerJoin(organizations, eq(organizations.id, campaigns.organizationId))
    .where(and(eq(campaigns.slug, slug), eq(campaigns.status, "published")))
    .limit(1);
  if (!row) return null;
  const { tier, ...rest } = row;
  return { ...rest, recurringEnabled: hasFeature(tier, "recurring") };
}

/**
 * What a campaign has raised: the sum of amount_cents and the number of donors over SUCCEEDED gifts
 * only (pending, failed, expired, refunded and voided never count). A gift with no known donor (the
 * donor gave no email) counts as one donor. Phase 4.
 */
async function raisedFor(orgId: string, campaignId: string, goalCents: number): Promise<CampaignProgress> {
  return withTenant(orgId, async (tx) => {
    const [row] = await tx
      .select({
        raised: sql<number>`coalesce(sum(${gifts.amountCents}), 0)::int`,
        donors: sql<number>`(count(distinct ${gifts.donorId}) + count(*) filter (where ${gifts.donorId} is null))::int`,
      })
      .from(gifts)
      .where(and(eq(gifts.campaignId, campaignId), eq(gifts.organizationId, orgId), isRaised));
    return { raisedCents: row.raised, goalCents, donorCount: row.donors };
  });
}

/** Progress of a published campaign. Used by the public page, so it works before any organisation is known. */
export async function getCampaignProgress(campaignId: string): Promise<CampaignProgress> {
  const [row] = await db
    .select({ goalCents: campaigns.goalCents, orgId: campaigns.organizationId })
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "published")))
    .limit(1);
  if (!row) throw new NotFoundError("Campaign not found");
  return raisedFor(row.orgId, campaignId, row.goalCents);
}

/** The public page's data in one call: the campaign and its progress, or null. */
export async function getPublicCampaignView(slug: string): Promise<{ campaign: PublicCampaign; progress: CampaignProgress } | null> {
  const campaign = await getPublishedCampaignBySlug(slug);
  if (!campaign) return null;
  try {
    return { campaign, progress: await getCampaignProgress(campaign.id) };
  } catch (e) {
    if (e instanceof NotFoundError) return null; // archived between the two reads
    throw e;
  }
}
