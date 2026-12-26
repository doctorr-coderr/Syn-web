// What a receipt must show about the organisation (FR-041): legal name, address, tax ID.
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { organizations } from "../db/schema";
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

/** Only the fields sent are changed. An empty text clears the field. */
export async function updateOrgDetails(orgId: string, rawInput: unknown): Promise<OrgDetails> {
  const input = orgDetailsSchema.parse(rawInput);
  const patch: Partial<Pick<typeof organizations.$inferInsert, "legalName" | "address" | "taxId">> = {};
  if (input.legalName !== undefined) patch.legalName = input.legalName;
  if (input.address !== undefined) patch.address = input.address;
  if (input.taxId !== undefined) patch.taxId = input.taxId;
  if (Object.keys(patch).length === 0) throw new InvalidError("Nothing to change");

  const updated = await db.update(organizations).set(patch).where(eq(organizations.id, orgId)).returning({ id: organizations.id });
  if (updated.length === 0) throw new NotFoundError("Organisation not found");
  return getOrgDetails(orgId);
}
