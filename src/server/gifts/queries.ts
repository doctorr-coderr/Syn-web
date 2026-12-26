// Reading gifts for staff screens (Phase 5, Track A). Every query filters by organization_id in code as
// well as relying on row-level security, and joins donors and campaigns only inside the same organisation.
import { and, count, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { campaigns, donors, giftSources, giftStatuses, gifts } from "../db/schema";
import { withTenant } from "../db/tenant";
import { NotFoundError } from "../http/errors";

export type GiftRow = {
  id: string;
  amountCents: number;
  status: (typeof giftStatuses)[number];
  source: (typeof giftSources)[number];
  method: string | null;
  note: string | null;
  donorId: string | null;
  donorName: string | null;
  campaignId: string | null;
  campaignTitle: string | null;
  /** The day the gift counts for: paid date (online) or date received (offline). */
  date: Date;
  coverFees: boolean;
  chargeCents: number | null;
  feePlatformCents: number;
  feeProcessingCents: number;
  voidReason: string | null;
  voidedAt: Date | null;
  createdAt: Date;
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const listGiftsSchema = z.object({
  source: z.enum(giftSources).optional(),
  // Without a status filter the list shows gifts that happened. Abandoned or failed attempts are only shown when asked for.
  status: z.enum(giftStatuses).optional(),
  campaignId: z.uuid().optional(),
  donorId: z.uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListGiftsInput = z.input<typeof listGiftsSchema>;

// A raw SQL expression comes back as text, so it is turned into a Date below (see toRow). The offline date is a
// calendar day, read as midnight UTC whatever time zone the database session uses.
const dayOf = sql<string>`coalesce(${gifts.paidAt}, (${gifts.receivedOn}::timestamp at time zone 'UTC'), ${gifts.createdAt})`;

type RawRow = Omit<GiftRow, "date"> & { date: string | Date };
const toRow = (r: RawRow): GiftRow => ({ ...r, date: new Date(r.date) });

const selection = {
  id: gifts.id, amountCents: gifts.amountCents, status: gifts.status, source: gifts.source, method: gifts.method,
  note: gifts.note, donorId: gifts.donorId, donorName: donors.name, campaignId: gifts.campaignId, campaignTitle: campaigns.title,
  date: dayOf, coverFees: gifts.coverFees, chargeCents: gifts.chargeCents, feePlatformCents: gifts.feePlatformCents,
  feeProcessingCents: gifts.feeProcessingCents, voidReason: gifts.voidReason, voidedAt: gifts.voidedAt, createdAt: gifts.createdAt,
};

function base(orgId: string) {
  return (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) =>
    tx.select(selection).from(gifts)
      .leftJoin(donors, and(eq(donors.id, gifts.donorId), eq(donors.organizationId, orgId)))
      .leftJoin(campaigns, and(eq(campaigns.id, gifts.campaignId), eq(campaigns.organizationId, orgId)));
}

export async function listGifts(orgId: string, input: ListGiftsInput | unknown = {}) {
  const f = listGiftsSchema.parse(input);
  const filters: SQL[] = [eq(gifts.organizationId, orgId)];
  if (f.source) filters.push(eq(gifts.source, f.source));
  filters.push(f.status ? eq(gifts.status, f.status) : inArray(gifts.status, ["succeeded", "refunded", "voided"]));
  if (f.campaignId) filters.push(eq(gifts.campaignId, f.campaignId));
  if (f.donorId) filters.push(eq(gifts.donorId, f.donorId));
  if (f.from) filters.push(gte(dayOf, sql`(${f.from}::timestamp at time zone 'UTC')`));
  if (f.to) filters.push(lte(dayOf, sql`((${f.to}::date + 1)::timestamp at time zone 'UTC') - interval '1 millisecond'`));
  const where = and(...filters);

  return withTenant(orgId, async (tx) => {
    const [{ total }] = await tx.select({ total: count() }).from(gifts).where(where);
    const rows = await base(orgId)(tx).where(where).orderBy(desc(dayOf), desc(gifts.id)).limit(f.pageSize).offset((f.page - 1) * f.pageSize);
    return { gifts: (rows as RawRow[]).map(toRow), total, page: f.page, pageSize: f.pageSize };
  });
}

export async function getGift(orgId: string, id: string): Promise<GiftRow & { receivedOn: string | null }> {
  return withTenant(orgId, async (tx) => {
    const [row] = await base(orgId)(tx)
      .where(and(eq(gifts.id, id), eq(gifts.organizationId, orgId))).limit(1);
    if (!row) throw new NotFoundError("Gift not found"); // 404, never 403
    const [extra] = await tx.select({ receivedOn: gifts.receivedOn }).from(gifts).where(and(eq(gifts.id, id), eq(gifts.organizationId, orgId)));
    return { ...toRow(row as RawRow), receivedOn: extra.receivedOn };
  });
}
