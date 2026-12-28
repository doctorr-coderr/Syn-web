// Calendar-day helpers for the dashboard and reports. Everything is a plain "YYYY-MM-DD" string and every
// calculation is done in UTC, so no time zone ever moves a gift to another day (SDS 5.2).
export const DASHBOARD_RANGES = ["30d", "90d", "year", "all"] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];
export type Granularity = "day" | "month";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (s: string) => ISO.test(s) && toIso(fromIso(s)) === s;

const fromIso = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date) => d.toISOString().slice(0, 10);

/** Today as a UTC calendar day. `now` can be given so tests do not depend on the clock. */
export const todayUtc = (now: Date = new Date()) => toIso(now);

export function addDays(iso: string, days: number): string {
  const d = fromIso(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toIso(d);
}

export const startOfMonth = (iso: string) => `${iso.slice(0, 7)}-01`;

/** Moves by whole months and keeps the day of the month where it exists (Mar 31 minus 1 month is Feb 28/29). */
export function addMonths(iso: string, months: number): string {
  const [y, m, day] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const lastDay = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return toIso(new Date(Date.UTC(ny, nm, Math.min(day, lastDay))));
}

/**
 * What a dashboard range means, as inclusive days.
 *  30d / 90d: the last 30 or 90 days including today. year: the last 12 calendar months, from the first day of
 *  the month 11 months ago through today. all: from the first gift's month through today, or through the last gift if that
 *  is later (so "all" never leaves a gift out and always equals the campaign totals); from is null when there is no gift.
 */
export function rangeBounds(range: DashboardRange, today: string, earliestGiftDay: string | null, latestGiftDay: string | null = null) {
  switch (range) {
    case "30d":
      return { from: addDays(today, -29), to: today, granularity: "day" as Granularity };
    case "90d":
      return { from: addDays(today, -89), to: today, granularity: "day" as Granularity };
    case "year":
      return { from: addMonths(startOfMonth(today), -11), to: today, granularity: "month" as Granularity };
    case "all":
      return {
        from: earliestGiftDay ? startOfMonth(earliestGiftDay) : null,
        to: latestGiftDay && latestGiftDay > today ? latestGiftDay : today,
        granularity: "month" as Granularity,
      };
  }
}

/** Every bucket from `from` to `to`: each day, or the first day of each month. No gaps. */
export function bucketsBetween(from: string, to: string, granularity: Granularity): string[] {
  const out: string[] = [];
  if (granularity === "day") {
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  } else {
    for (let d = startOfMonth(from); d <= to; d = addMonths(d, 1)) out.push(d);
  }
  return out;
}

/** "Lapsed" donors have not given in the last 12 months: this is the last day that still counts as "12 months ago". */
export const lapsedCutoff = (today: string) => addMonths(today, -12);
