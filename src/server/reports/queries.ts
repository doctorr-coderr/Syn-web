// The numbers (PHASE6.md, Track B). Every query reads `gifts` through the shared rules in rules.ts (succeeded only,
// one definition of the gift's day), runs inside withTenant, and ALSO filters by organization_id in code.
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { campaigns, donors, giftSources, gifts } from "../db/schema";
import { withTenant } from "../db/tenant";
import { InvalidError } from "../http/errors";
import {
  bucketsBetween, DASHBOARD_RANGES, isIsoDate, lapsedCutoff, rangeBounds, todayUtc,
  type DashboardRange, type Granularity,
} from "./dates";
import { giftDay, netCents, raisedGifts, sumOf, toNumber } from "./rules";

/** A report is cut at this many rows when downloaded, and says so. */
export const EXPORT_ROW_LIMIT = 50_000;

const dayText = sql<string>`(${giftDay})::text`;
const monthText = sql<string>`to_char(date_trunc('month', ${giftDay}), 'YYYY-MM-DD')`;

// ---------------------------------------------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------------------------------------------

export type SeriesPoint = { date: string; raisedCents: number; giftCount: number };
export type Dashboard = {
  range: DashboardRange;
  /** First and last day of the range (inclusive). `from` is null for "all" when there are no gifts. */
  from: string | null;
  to: string;
  granularity: Granularity;
  /** False only for an organisation with no counted gift at all: the screen shows "No gifts yet". */
  hasGifts: boolean;
  totalCents: number;
  giftCount: number;
  averageCents: number;
  /** Distinct donors who gave. A gift with no donor recorded counts as one donor, the same rule as a campaign's progress. */
  donorCount: number;
  newDonorCount: number;
  /** What the organisation keeps: charged amounts minus fees (offline and imported gifts have no fees). */
  netCents: number;
  /** Fees on online gifts (what the organisation, or the donor who covered them, paid). */
  fees: { platformCents: number; processingCents: number; totalCents: number };
  series: SeriesPoint[];
  bySource: { source: (typeof giftSources)[number]; raisedCents: number; giftCount: number }[];
  topCampaigns: { id: string; title: string; raisedCents: number; giftCount: number }[];
  recentGifts: {
    id: string; date: string; amountCents: number; source: (typeof giftSources)[number];
    donorName: string | null; campaignTitle: string | null;
  }[];
};

export const dashboardRangeSchema = z.enum(DASHBOARD_RANGES).default("30d");

/** `now` can be given so tests do not depend on the clock. */
export async function getDashboard(orgId: string, rangeInput: unknown = "30d", now: Date = new Date()): Promise<Dashboard> {
  // parsed inside an object so a bad value is reported under the name "range"
  const { range } = z.object({ range: dashboardRangeSchema }).parse({ range: rangeInput });
  const today = todayUtc(now);

  return withTenant(orgId, async (tx) => {
    const [overall] = await tx
      .select({ first: sql<string | null>`min(${giftDay})::text`, last: sql<string | null>`max(${giftDay})::text`, count: sql<number>`count(*)::int` })
      .from(gifts)
      .where(raisedGifts(orgId));
    const { from, to, granularity } = rangeBounds(range, today, overall.first, overall.last);

    const inRange: SQL = and(
      raisedGifts(orgId),
      from ? sql`${giftDay} >= ${from}::date` : undefined,
      sql`${giftDay} <= ${to}::date`,
    )!;

    const [t] = await tx
      .select({
        total: sumOf(gifts.amountCents),
        count: sql<number>`count(*)::int`,
        donors: sql<number>`(count(distinct ${gifts.donorId}) + count(*) filter (where ${gifts.donorId} is null))::int`,
        net: sumOf(netCents),
        platform: sql<string>`coalesce(sum(${gifts.feePlatformCents}) filter (where ${gifts.source} = 'online'), 0)::text`,
        processing: sql<string>`coalesce(sum(${gifts.feeProcessingCents}) filter (where ${gifts.source} = 'online'), 0)::text`,
      })
      .from(gifts)
      .where(inRange);

    const bucket = granularity === "day" ? dayText : monthText;
    const seriesRows = from
      ? await tx
          .select({ bucket, raised: sumOf(gifts.amountCents), count: sql<number>`count(*)::int` })
          .from(gifts)
          .where(inRange)
          .groupBy(bucket)
      : [];
    const byBucket = new Map(seriesRows.map((r) => [r.bucket, r]));
    // Days (or months) with no gifts are zeros, not missing.
    const series: SeriesPoint[] = from
      ? bucketsBetween(from, to, granularity).map((date) => ({
          date,
          raisedCents: toNumber(byBucket.get(date)?.raised),
          giftCount: byBucket.get(date)?.count ?? 0,
        }))
      : [];

    const sourceRows = await tx
      .select({ source: gifts.source, raised: sumOf(gifts.amountCents), count: sql<number>`count(*)::int` })
      .from(gifts)
      .where(inRange)
      .groupBy(gifts.source);
    const bySource = giftSources.map((source) => {
      const r = sourceRows.find((x) => x.source === source);
      return { source, raisedCents: toNumber(r?.raised), giftCount: r?.count ?? 0 };
    });

    const raisedPerCampaign = sql<string>`coalesce(sum(${gifts.amountCents}), 0)`;
    const topRows = await tx
      .select({ id: campaigns.id, title: campaigns.title, raised: sumOf(gifts.amountCents), count: sql<number>`count(*)::int` })
      .from(gifts)
      .innerJoin(campaigns, and(eq(campaigns.id, gifts.campaignId), eq(campaigns.organizationId, orgId)))
      .where(inRange)
      .groupBy(campaigns.id, campaigns.title)
      .orderBy(desc(raisedPerCampaign), asc(campaigns.title), asc(campaigns.id))
      .limit(5);

    const recentRows = await tx
      .select({
        id: gifts.id, date: dayText, amountCents: gifts.amountCents, source: gifts.source,
        donorName: donors.name, campaignTitle: campaigns.title,
      })
      .from(gifts)
      .leftJoin(donors, and(eq(donors.id, gifts.donorId), eq(donors.organizationId, orgId)))
      .leftJoin(campaigns, and(eq(campaigns.id, gifts.campaignId), eq(campaigns.organizationId, orgId)))
      .where(inRange)
      .orderBy(desc(giftDay), desc(gifts.createdAt), desc(gifts.id))
      .limit(10);

    const [nd] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(donors)
      .where(
        and(
          eq(donors.organizationId, orgId),
          // "all" counts every donor, including those added before the first gift
          from && range !== "all" ? sql`(${donors.createdAt} at time zone 'UTC')::date >= ${from}::date` : undefined,
          sql`(${donors.createdAt} at time zone 'UTC')::date <= ${to}::date`,
        ),
      );

    const totalCents = toNumber(t.total);
    const platformCents = toNumber(t.platform);
    const processingCents = toNumber(t.processing);
    return {
      range, from, to, granularity,
      hasGifts: overall.count > 0,
      totalCents,
      giftCount: t.count,
      averageCents: t.count === 0 ? 0 : Math.round(totalCents / t.count),
      donorCount: t.donors,
      newDonorCount: nd.n,
      netCents: toNumber(t.net),
      fees: { platformCents, processingCents, totalCents: platformCents + processingCents },
      series,
      bySource,
      topCampaigns: topRows.map((r) => ({ id: r.id, title: r.title, raisedCents: toNumber(r.raised), giftCount: r.count })),
      recentGifts: recentRows,
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Gifts report
// ---------------------------------------------------------------------------------------------------------------

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD").refine(isIsoDate, "That is not a real date");
const blank = (v: unknown) => (v === "" ? undefined : v);

export const giftsReportSchema = z.object({
  from: z.preprocess(blank, isoDay.optional()),
  to: z.preprocess(blank, isoDay.optional()),
  campaignId: z.preprocess(blank, z.uuid().optional()),
  donorId: z.preprocess(blank, z.uuid().optional()),
  source: z.preprocess(blank, z.enum(giftSources).optional()),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type GiftsReportInput = z.input<typeof giftsReportSchema>;

export type GiftReportRow = {
  id: string; date: string; donorName: string | null; campaignTitle: string | null;
  source: (typeof giftSources)[number]; method: string | null;
  amountCents: number; feesCents: number; netCents: number;
};
export type GiftsReport = {
  rows: GiftReportRow[];
  /** Number of gifts matching the filters (all pages). */
  total: number;
  /** Sums over ALL matching gifts, not only this page. */
  totals: { amountCents: number; feesCents: number; netCents: number };
  page: number;
  pageSize: number;
  /** Only for a download: true when more gifts matched than the 50,000 written. */
  truncated: boolean;
};

function checkRange(f: { from?: string; to?: string }) {
  if (f.from && f.to && f.from > f.to) throw new InvalidError("The end date is before the start date", { to: "The end date is before the start date" });
}

async function queryGifts(orgId: string, f: z.output<typeof giftsReportSchema>, limit: number, offset: number): Promise<GiftsReport> {
  checkRange(f);
  const where = and(
    raisedGifts(orgId),
    f.from ? sql`${giftDay} >= ${f.from}::date` : undefined,
    f.to ? sql`${giftDay} <= ${f.to}::date` : undefined,
    f.campaignId ? eq(gifts.campaignId, f.campaignId) : undefined,
    f.donorId ? eq(gifts.donorId, f.donorId) : undefined,
    f.source ? eq(gifts.source, f.source) : undefined,
  )!;
  const fees = sql<number>`(${gifts.feePlatformCents} + ${gifts.feeProcessingCents})`;

  return withTenant(orgId, async (tx) => {
    const [sums] = await tx
      .select({ count: sql<number>`count(*)::int`, amount: sumOf(gifts.amountCents), fees: sumOf(fees), net: sumOf(netCents) })
      .from(gifts)
      .where(where);
    const rows = await tx
      .select({
        id: gifts.id, date: dayText, donorName: donors.name, campaignTitle: campaigns.title, source: gifts.source,
        method: gifts.method, amountCents: gifts.amountCents, feesCents: fees, netCents,
      })
      .from(gifts)
      .leftJoin(donors, and(eq(donors.id, gifts.donorId), eq(donors.organizationId, orgId)))
      .leftJoin(campaigns, and(eq(campaigns.id, gifts.campaignId), eq(campaigns.organizationId, orgId)))
      .where(where)
      .orderBy(desc(giftDay), desc(gifts.createdAt), desc(gifts.id))
      .limit(limit)
      .offset(offset);
    return {
      rows: rows.map((r) => ({ ...r, feesCents: Number(r.feesCents), netCents: Number(r.netCents) })),
      total: sums.count,
      totals: { amountCents: toNumber(sums.amount), feesCents: toNumber(sums.fees), netCents: toNumber(sums.net) },
      page: Math.floor(offset / Math.max(limit, 1)) + 1,
      pageSize: limit,
      truncated: false,
    };
  });
}

/** One page of the gifts report, for the screen. */
export async function giftsReport(orgId: string, input: GiftsReportInput | unknown = {}): Promise<GiftsReport> {
  const f = giftsReportSchema.parse(input);
  return queryGifts(orgId, f, f.pageSize, (f.page - 1) * f.pageSize);
}

/** Every matching gift up to the 50,000-row cap, for a download. */
export async function giftsForExport(orgId: string, input: GiftsReportInput | unknown = {}): Promise<GiftsReport> {
  const f = giftsReportSchema.parse(input);
  const r = await queryGifts(orgId, f, EXPORT_ROW_LIMIT, 0);
  return { ...r, page: 1, pageSize: EXPORT_ROW_LIMIT, truncated: r.total > EXPORT_ROW_LIMIT };
}

// ---------------------------------------------------------------------------------------------------------------
// Donors report
// ---------------------------------------------------------------------------------------------------------------

export const DONOR_SORTS = ["total", "gifts", "first", "last", "name"] as const;

const flag = z.preprocess((v) => (v === "1" || v === "true" || v === true ? true : v === "" || v === "0" || v === "false" || v === undefined ? false : v), z.boolean());

export const donorsReportSchema = z.object({
  q: z.preprocess(blank, z.string().trim().max(120).optional()),
  /** Donors who gave before, but not in the last 12 months. */
  lapsed: flag.default(false),
  sort: z.preprocess(blank, z.enum(DONOR_SORTS).default("total")),
  dir: z.preprocess(blank, z.enum(["asc", "desc"]).optional()),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type DonorsReportInput = z.input<typeof donorsReportSchema>;

export type DonorReportRow = {
  id: string; name: string; email: string | null; phone: string | null; tags: string[];
  totalCents: number; giftCount: number; firstGiftDate: string | null; lastGiftDate: string | null;
};
export type DonorsReport = { rows: DonorReportRow[]; total: number; page: number; pageSize: number; truncated: boolean };

async function queryDonors(
  orgId: string, f: z.output<typeof donorsReportSchema>, limit: number, offset: number, now: Date,
): Promise<DonorsReport> {
  const total = sql<string>`coalesce(sum(${gifts.amountCents}), 0)`;
  const count = sql<number>`count(${gifts.id})`;
  const first = sql<string | null>`min(${giftDay})`;
  const last = sql<string | null>`max(${giftDay})`;
  const sortExpr = { total, gifts: count, first, last, name: sql`lower(${donors.name})` }[f.sort];
  const dir = f.dir ?? (f.sort === "name" || f.sort === "first" ? "asc" : "desc");

  const search = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const where = and(
    eq(donors.organizationId, orgId),
    search ? sql`(${donors.name} ilike ${search} or ${donors.email} ilike ${search})` : undefined,
  )!;
  const cutoff = lapsedCutoff(todayUtc(now));

  return withTenant(orgId, async (tx) => {
    const rows = await tx
      .select({
        id: donors.id, name: donors.name, email: donors.email, phone: donors.phone, tags: donors.tags,
        total, count, first: sql<string | null>`${first}::text`, last: sql<string | null>`${last}::text`,
        all: sql<number>`(count(*) over ())::int`,
      })
      .from(donors)
      .leftJoin(gifts, and(eq(gifts.donorId, donors.id), eq(gifts.organizationId, orgId), raisedGifts(orgId)))
      .where(where)
      .groupBy(donors.id)
      .having(f.lapsed ? sql`count(${gifts.id}) > 0 and max(${giftDay}) <= ${cutoff}::date` : undefined)
      .orderBy(dir === "asc" ? sql`${sortExpr} asc nulls last` : sql`${sortExpr} desc nulls last`, asc(donors.name), asc(donors.id))
      .limit(limit)
      .offset(offset);
    return {
      rows: rows.map((r) => ({
        id: r.id, name: r.name, email: r.email, phone: r.phone, tags: r.tags,
        totalCents: toNumber(r.total), giftCount: Number(r.count), firstGiftDate: r.first, lastGiftDate: r.last,
      })),
      total: rows[0]?.all ?? 0,
      page: Math.floor(offset / Math.max(limit, 1)) + 1,
      pageSize: limit,
      truncated: false,
    };
  });
}

export async function donorsReport(orgId: string, input: DonorsReportInput | unknown = {}, now: Date = new Date()): Promise<DonorsReport> {
  const f = donorsReportSchema.parse(input);
  return queryDonors(orgId, f, f.pageSize, (f.page - 1) * f.pageSize, now);
}

export async function donorsForExport(orgId: string, input: DonorsReportInput | unknown = {}, now: Date = new Date()): Promise<DonorsReport> {
  const f = donorsReportSchema.parse(input);
  const r = await queryDonors(orgId, f, EXPORT_ROW_LIMIT, 0, now);
  return { ...r, page: 1, pageSize: EXPORT_ROW_LIMIT, truncated: r.total > EXPORT_ROW_LIMIT };
}

// ---------------------------------------------------------------------------------------------------------------
// Campaigns report
// ---------------------------------------------------------------------------------------------------------------

export type CampaignReportRow = {
  id: string; title: string; status: "draft" | "published" | "archived";
  goalCents: number; raisedCents: number;
  /** Raised as a percent of the goal (can be above 100), or null when the campaign has no goal. */
  percent: number | null;
  giftCount: number;
};

export async function campaignsReport(orgId: string): Promise<{ rows: CampaignReportRow[]; total: number }> {
  return withTenant(orgId, async (tx) => {
    const raised = sql<string>`coalesce(sum(${gifts.amountCents}), 0)`;
    const rows = await tx
      .select({
        id: campaigns.id, title: campaigns.title, status: campaigns.status, goalCents: campaigns.goalCents,
        raised: sql<string>`${raised}::text`, count: sql<number>`count(${gifts.id})::int`,
      })
      .from(campaigns)
      .leftJoin(gifts, and(eq(gifts.campaignId, campaigns.id), eq(gifts.organizationId, orgId), raisedGifts(orgId)))
      .where(eq(campaigns.organizationId, orgId))
      .groupBy(campaigns.id)
      .orderBy(desc(raised), asc(campaigns.title), asc(campaigns.id));
    const out = rows.map((r) => {
      const raisedCents = toNumber(r.raised);
      return {
        id: r.id, title: r.title, status: r.status, goalCents: r.goalCents, raisedCents,
        percent: r.goalCents > 0 ? Math.round((raisedCents * 100) / r.goalCents) : null,
        giftCount: r.count,
      };
    });
    return { rows: out, total: out.length };
  });
}
