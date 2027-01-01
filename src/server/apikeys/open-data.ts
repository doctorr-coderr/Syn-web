// What the donor API returns and accepts. Only what another tool needs: no consent flags or notes, no hashes,
// no import ids, and nothing from another organisation (every query goes through the organisation-aware services).
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { createDonorSchema } from "../crm/schemas";
import { getDonor, listDonors, type Donor } from "../crm/donors";
import { donors } from "../db/schema";
import { withTenant } from "../db/tenant";
import { listGifts } from "../gifts/queries";

export type OpenDonor = { id: string; name: string; email: string | null; phone: string | null; tags: string[]; createdAt: Date };
export const toOpenDonor = (d: Donor): OpenDonor => ({ id: d.id, name: d.name, email: d.email, phone: d.phone, tags: d.tags, createdAt: d.createdAt });

export async function openListDonors(orgId: string, params: unknown) {
  const { q, page, pageSize } = (params ?? {}) as Record<string, unknown>;
  const r = await listDonors(orgId, { q, page, pageSize }); // only these three: no tag or other filters are passed through
  return { donors: r.donors.map(toOpenDonor), total: r.total, page: r.page, pageSize: r.pageSize };
}

export async function openGetDonor(orgId: string, id: string) {
  return toOpenDonor(await getDonor(orgId, id));
}

// What a tool may send. Consent is deliberately NOT here: only a person can give it, on a form.
export const openDonorSchema = createDonorSchema.pick({ name: true, email: true, phone: true, tags: true }).strict();

function isUniqueViolation(e: unknown): boolean {
  const code = (x: unknown) => (typeof x === "object" && x !== null ? (x as { code?: unknown }).code : undefined);
  return code(e) === "23505" || code((e as { cause?: unknown } | null)?.cause) === "23505";
}

/**
 * Create a donor, or update the one with the same email. Same rule as the CSV import: an existing donor is only ever
 * FILLED IN (an empty phone, more tags), never overwritten. The name of an existing donor is never changed.
 */
export async function upsertOpenDonor(orgId: string, rawInput: unknown): Promise<{ donor: OpenDonor; created: boolean }> {
  const data = openDonorSchema.parse(rawInput);
  const attempt = () => withTenant(orgId, async (tx) => {
    if (data.email) {
      const [existing] = await tx.select().from(donors)
        .where(and(eq(donors.organizationId, orgId), sql`lower(${donors.email}) = ${data.email}`)).for("update").limit(1);
      if (existing) {
        const patch: { phone?: string; tags?: string[] } = {};
        if (!existing.phone && data.phone) patch.phone = data.phone;
        const merged = [...new Set([...existing.tags, ...data.tags])].slice(0, 20);
        if (merged.length > existing.tags.length) patch.tags = merged;
        if (Object.keys(patch).length === 0) return { donor: existing, created: false };
        const [row] = await tx.update(donors).set(patch).where(and(eq(donors.id, existing.id), eq(donors.organizationId, orgId))).returning();
        return { donor: row, created: false };
      }
    }
    const [row] = await tx.insert(donors).values({ organizationId: orgId, ...data }).returning();
    return { donor: row, created: true };
  });
  try {
    const r = await attempt();
    return { donor: toOpenDonor(r.donor), created: r.created };
  } catch (e) {
    // Two requests with the same new email at the same moment: the second finds the first's row and fills it in.
    if (!isUniqueViolation(e)) throw e;
    const r = await attempt();
    return { donor: toOpenDonor(r.donor), created: r.created };
  }
}

const openGiftsSchema = z.object({
  from: z.string().optional(), to: z.string().optional(), donorId: z.string().optional(),
  page: z.string().optional(), pageSize: z.string().optional(),
});

/** Read-only. Filters by date and donor only. Left out on purpose: notes, void reasons, fees, method. */
export async function openListGifts(orgId: string, params: unknown) {
  const p = openGiftsSchema.parse(params ?? {});
  const r = await listGifts(orgId, { from: p.from, to: p.to, donorId: p.donorId, page: p.page, pageSize: p.pageSize });
  return {
    gifts: r.gifts.map((g) => ({
      id: g.id, amountCents: g.amountCents, status: g.status, source: g.source, date: g.date,
      donorId: g.donorId, campaignId: g.campaignId, campaignTitle: g.campaignTitle,
    })),
    total: r.total, page: r.page, pageSize: r.pageSize,
  };
}
