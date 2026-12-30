// What Free and Plus organisations get (Phase 7). ONE table: every screen and route that depends on the plan asks
// here, so Free and Plus can never disagree. Syn does not bill organisations in this project: an admin switches
// the tier on the Plan screen, and the change is audited.
import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { organizations } from "../db/schema";
import { AppError, NotFoundError } from "../http/errors";

export const TIERS = ["free", "plus"] as const;
export type Tier = (typeof TIERS)[number];

export const FEATURES = ["recurring", "custom_domain", "api", "events", "messaging"] as const;
export type Feature = (typeof FEATURES)[number];

/** Shown on upgrade cards and in error messages. */
export const FEATURE_LABELS: Record<Feature, string> = {
  recurring: "Recurring gifts",
  custom_domain: "Custom domain",
  api: "Donor API and API keys",
  events: "Events",
  messaging: "Messaging",
};

const TIER_FEATURES: Record<Tier, readonly Feature[]> = {
  free: [],
  plus: FEATURES,
};

export function hasFeature(tier: string, feature: Feature): boolean {
  const list = (TIER_FEATURES as Record<string, readonly Feature[] | undefined>)[tier];
  return !!list && list.includes(feature);
}

/** 403 with the feature name in `fields`, so a screen can show an upgrade card instead of an error. */
export class PlanRequiredError extends AppError {
  constructor(feature: Feature) {
    super("forbidden", 403, "This is a Plus feature", { feature });
  }
}

export async function getTier(orgId: string): Promise<Tier> {
  const [row] = await db.select({ tier: organizations.tier }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!row) throw new NotFoundError("Organisation not found");
  return row.tier;
}

/** Throws PlanRequiredError unless the organisation's plan includes the feature. */
export async function requireFeature(orgId: string, feature: Feature): Promise<void> {
  if (!hasFeature(await getTier(orgId), feature)) throw new PlanRequiredError(feature);
}
