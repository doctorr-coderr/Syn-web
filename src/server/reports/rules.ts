// THE one definition of "raised" and of "which day a gift counts for" (PHASE6.md, "The rules both tracks rely on").
// The dashboard, every report and the campaign progress bar all use these, so they can never disagree.
import { and, eq, type SQL, sql } from "drizzle-orm";
import { gifts } from "../db/schema";

/** A gift counts toward totals only when it succeeded: online, offline and imported alike. Voided, refunded, pending, failed and expired never count. */
export const isRaised: SQL = eq(gifts.status, "succeeded");

/** The gifts of one organisation that count. Always start report queries from this. */
export const raisedGifts = (orgId: string): SQL => and(eq(gifts.organizationId, orgId), isRaised)!;

/**
 * The calendar day a gift counts for: the UTC day Stripe confirmed it (online), or the day it arrived
 * (offline and imported, a plain date with no time zone). Falls back to the day the row was made.
 */
export const giftDay: SQL<string> = sql`coalesce(
  case when ${gifts.source} = 'online' then (${gifts.paidAt} at time zone 'UTC')::date else ${gifts.receivedOn} end,
  (${gifts.createdAt} at time zone 'UTC')::date)`;

/** What the organisation keeps from a gift: what was charged (the gift itself for offline and imported) minus the fees. */
export const netCents: SQL<number> = sql`(coalesce(${gifts.chargeCents}, ${gifts.amountCents}) - ${gifts.feePlatformCents} - ${gifts.feeProcessingCents})`;

/** Sums come back from Postgres as text (they can exceed 32 bits); this makes them numbers again. */
export const sumOf = (expr: SQL | typeof gifts.amountCents) => sql<string>`coalesce(sum(${expr}), 0)::text`;
export const toNumber = (v: string | number | null | undefined) => Number(v ?? 0);
