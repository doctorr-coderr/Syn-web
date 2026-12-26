// Donor services (Phase 3, Track A). Every function takes the organisation id first and runs inside
// withTenant, so row-level security keeps organisations apart. Each query ALSO filters by
// organization_id in code: two locks on the same door (and it keeps the code honest if a policy changes).
import { and, asc, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { campaigns, donors, gifts } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { ConflictError, NotFoundError } from "../http/errors";
import {
  createDonorSchema, listDonorsSchema, updateDonorSchema,
  type CreateDonorInput, type ListDonorsInput, type UpdateDonorInput,
} from "./schemas";

export type Donor = typeof donors.$inferSelect;

function isUniqueViolation(e: unknown): boolean {
  const code = (x: unknown) => (typeof x === "object" && x !== null ? (x as { code?: unknown }).code : undefined);
  return code(e) === "23505" || code((e as { cause?: unknown } | null)?.cause) === "23505";
}

const duplicateEmail = () =>
  new ConflictError("A donor with this email already exists", { email: "A donor with this email already exists" });

/** Make a person's search text safe for LIKE: "50%" must mean the characters 5, 0, %, not "anything". */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

async function loadOwn(tx: Tx, orgId: string, id: string, forUpdate = false): Promise<Donor> {
  const q = tx.select().from(donors).where(and(eq(donors.id, id), eq(donors.organizationId, orgId))).limit(1);
  const [row] = forUpdate ? await q.for("update") : await q;
  if (!row) throw new NotFoundError("Donor not found"); // 404, never 403
  return row;
}

export async function createDonor(orgId: string, input: CreateDonorInput | unknown): Promise<Donor> {
  const data = createDonorSchema.parse(input);
  try {
    return await withTenant(orgId, async (tx) => {
      const [row] = await tx.insert(donors).values({ organizationId: orgId, ...data }).returning();
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicateEmail();
    throw e;
  }
}

export async function listDonors(
  orgId: string, input: ListDonorsInput | unknown = {},
): Promise<{ donors: Donor[]; total: number; page: number; pageSize: number }> {
  const { q, tag, page, pageSize } = listDonorsSchema.parse(input);
  const filters = [eq(donors.organizationId, orgId)];
  if (q) filters.push(or(ilike(donors.name, likePattern(q)), ilike(donors.email, likePattern(q)))!);
  if (tag) filters.push(sql`${donors.tags} @> ARRAY[${tag}]::text[]`);
  const where = and(...filters);

  return withTenant(orgId, async (tx) => {
    const [{ total }] = await tx.select({ total: count() }).from(donors).where(where);
    const rows = await tx
      .select().from(donors).where(where)
      .orderBy(asc(sql`lower(${donors.name})`), asc(donors.id))
      .limit(pageSize).offset((page - 1) * pageSize);
    return { donors: rows, total, page, pageSize };
  });
}

export async function getDonor(orgId: string, id: string): Promise<Donor> {
  return withTenant(orgId, (tx) => loadOwn(tx, orgId, id));
}

export async function updateDonor(orgId: string, id: string, input: UpdateDonorInput | unknown): Promise<Donor> {
  const patch = updateDonorSchema.parse(input);
  try {
    return await withTenant(orgId, async (tx) => {
      await loadOwn(tx, orgId, id, true);
      if (Object.keys(patch).length === 0) return loadOwn(tx, orgId, id);
      const [row] = await tx
        .update(donors).set(patch)
        .where(and(eq(donors.id, id), eq(donors.organizationId, orgId)))
        .returning();
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicateEmail();
    throw e;
  }
}

/** Replace a donor's tags with exactly this list. */
export async function setTags(orgId: string, id: string, tags: string[]): Promise<Donor> {
  return updateDonor(orgId, id, { tags });
}

/** Every tag this organisation uses, for the filter box. */
export async function listTags(orgId: string): Promise<string[]> {
  return withTenant(orgId, async (tx) => {
    const rows = await tx.execute<{ tag: string }>(
      sql`select distinct unnest(tags) as tag from donors where organization_id = ${orgId} order by tag`,
    );
    return rows.rows.map((r) => r.tag);
  });
}

/**
 * Used by the donation flow: the donor with this email, or a new one. Safe when two gifts from the same
 * new person arrive at the same moment: the unique index lets only one insert win, the loser reads the
 * winner's row. An existing donor is NOT changed (a gift form must not rewrite a record).
 *
 * The Tx version runs inside a transaction the caller already opened (the webhook does, so the gift
 * and its donor are saved together or not at all). The plain version opens its own.
 */
export async function findOrCreateDonorByEmailTx(
  tx: Tx, orgId: string, input: { name: string; email: string; phone?: string | null },
): Promise<{ donor: Donor; created: boolean }> {
  const data = createDonorSchema.parse({ name: input.name, email: input.email, phone: input.phone ?? null });
  if (!data.email) throw new ConflictError("An email address is needed to match a donor", { email: "Enter a valid email address" });
  const email = data.email;
  const [inserted] = await tx
    .insert(donors).values({ organizationId: orgId, ...data })
    .onConflictDoNothing()
    .returning();
  if (inserted) return { donor: inserted, created: true };
  const [existing] = await tx
    .select().from(donors)
    .where(and(eq(donors.organizationId, orgId), sql`lower(${donors.email}) = ${email}`))
    .limit(1);
  return { donor: existing, created: false };
}

export async function findOrCreateDonorByEmail(
  orgId: string, input: { name: string; email: string; phone?: string | null },
): Promise<{ donor: Donor; created: boolean }> {
  return withTenant(orgId, (tx) => findOrCreateDonorByEmailTx(tx, orgId, input));
}

export type DonorGift = {
  id: string;
  amountCents: number;
  status: "succeeded" | "refunded" | "voided";
  source: "online" | "offline" | "imported";
  campaignTitle: string | null;
  date: Date;
};

/**
 * A donor's giving history: gifts that happened (succeeded, refunded, voided), newest first.
 * Pending, failed and expired attempts are not part of a person's history. The total counts only
 * succeeded gifts (SDS 5.2: totals exclude voided and non-succeeded rows).
 */
export async function getDonorHistory(
  orgId: string, donorId: string,
): Promise<{ gifts: DonorGift[]; totalCents: number; giftCount: number }> {
  return withTenant(orgId, async (tx) => {
    await loadOwn(tx, orgId, donorId); // 404 for another organisation's donor
    const rows = await tx
      .select({
        id: gifts.id, amountCents: gifts.amountCents, status: gifts.status, source: gifts.source,
        campaignTitle: campaigns.title, paidAt: gifts.paidAt, receivedOn: gifts.receivedOn, createdAt: gifts.createdAt,
      })
      .from(gifts)
      .leftJoin(campaigns, and(eq(campaigns.id, gifts.campaignId), eq(campaigns.organizationId, orgId)))
      .where(and(eq(gifts.organizationId, orgId), eq(gifts.donorId, donorId), inArray(gifts.status, ["succeeded", "refunded", "voided"])))
      .orderBy(desc(sql`coalesce(${gifts.paidAt}, (${gifts.receivedOn}::timestamp at time zone 'UTC'), ${gifts.createdAt})`), desc(gifts.id));
    const list: DonorGift[] = rows.map((r) => ({
      id: r.id, amountCents: r.amountCents, status: r.status as DonorGift["status"], source: r.source,
      campaignTitle: r.campaignTitle, date: r.paidAt ?? (r.receivedOn ? new Date(r.receivedOn) : r.createdAt),
    }));
    const done = list.filter((g) => g.status === "succeeded");
    return { gifts: list, totalCents: done.reduce((n, g) => n + g.amountCents, 0), giftCount: done.length };
  });
}
