// What a receipt must show about the organisation (FR-041): legal name, address, tax ID.
import { eq } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "../audit";
import { db } from "../db/client";
import { organizations } from "../db/schema";
import { withTenant } from "../db/tenant";
import { InvalidError, NotFoundError } from "../http/errors";

export type OrgDetails = { name: string; legalName: string | null; address: string | null; taxId: string | null };

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export const orgDetailsSchema = z.object({
  legalName: optionalText(200),
  address: optionalText(500),
  taxId: optionalText(50),
});

export async function getOrgDetails(orgId: string): Promise<OrgDetails> {
  const [o] = await db
    .select({ name: organizations.name, legalName: organizations.legalName, address: organizations.address, taxId: organizations.taxId })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (!o) throw new NotFoundError("Organisation not found");
  return o;
}

/** Only the fields sent are changed. An empty text clears a field. The change and its audit entry are saved together. */
export async function updateOrgDetails(orgId: string, rawInput: unknown, actorId: string | null = null): Promise<OrgDetails> {
  const input = orgDetailsSchema.parse(rawInput);
  const patch: Partial<Pick<typeof organizations.$inferInsert, "legalName" | "address" | "taxId">> = {};
  if (input.legalName !== undefined) patch.legalName = input.legalName;
  if (input.address !== undefined) patch.address = input.address;
  if (input.taxId !== undefined) patch.taxId = input.taxId;
  if (Object.keys(patch).length === 0) throw new InvalidError("Nothing to change");

  await withTenant(orgId, async (tx) => {
    const [current] = await tx
      .select({ legalName: organizations.legalName, address: organizations.address, taxId: organizations.taxId })
      .from(organizations).where(eq(organizations.id, orgId)).for("update").limit(1);
    if (!current) throw new NotFoundError("Organisation not found");
    await tx.update(organizations).set(patch).where(eq(organizations.id, orgId));
    // Only the fields whose value really changed go into the entry.
    const before: Record<string, string | null> = {};
    const after: Record<string, string | null> = {};
    for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
      const was = current[key] ?? null;
      const now = patch[key] ?? null;
      if (was !== now) { before[key] = was; after[key] = now; }
    }
    if (Object.keys(after).length > 0) {
      await writeAudit(tx, { organizationId: orgId, actorUserId: actorId, action: "org.settings_changed", entityType: "organization", entityId: orgId, before, after });
    }
  });
  return getOrgDetails(orgId);
}
