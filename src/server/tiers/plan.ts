// The Plan screen's service (Phase 7). Syn does not bill organisations in this project: an admin switches the tier,
// and the switch is audited. Every feature check elsewhere goes through features.ts, never through the tier column.
import { eq } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "../audit";
import { organizations } from "../db/schema";
import { withTenant } from "../db/tenant";
import { ConflictError, NotFoundError } from "../http/errors";
import { TIERS, type Tier } from "./features";

export const changeTierSchema = z.object({ tier: z.enum(TIERS, { error: "Choose Free or Plus" }) });

/** Moves the organisation to `tier`. The change and its audit entry are saved together. */
export async function changeTier(orgId: string, actorId: string | null, rawInput: unknown): Promise<{ tier: Tier }> {
  const { tier } = changeTierSchema.parse(rawInput);
  return withTenant(orgId, async (tx) => {
    const [org] = await tx.select({ tier: organizations.tier }).from(organizations).where(eq(organizations.id, orgId)).for("update").limit(1);
    if (!org) throw new NotFoundError("Organisation not found");
    if (org.tier === tier) throw new ConflictError(`Your organisation is already on ${tier === "plus" ? "Plus" : "Free"}`);
    await tx.update(organizations).set({ tier }).where(eq(organizations.id, orgId));
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actorId, action: "tier.changed", entityType: "organization", entityId: orgId,
      before: { tier: org.tier }, after: { tier },
    });
    return { tier };
  });
}
