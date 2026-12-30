// Small display helpers for the dashboard and report screens. Days are plain "YYYY-MM-DD" strings and are only ever
// formatted in UTC, so a gift never moves to another day on screen.
const fmt = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });

export const formatDay = (iso: string) => fmt(iso, { month: "short", day: "numeric", year: "numeric" });
export const formatShortDay = (iso: string) => fmt(iso, { month: "short", day: "numeric" });
export const formatMonth = (iso: string) => fmt(iso, { month: "short", year: "numeric" });

/** Whole dollars with thousands separators, for chart axes: 120000 -> "$1,200". */
export const axisMoney = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;

/** A round number at or above `maxCents` (1, 2, 5 or 10 times a power of ten dollars, at least $10) so axis labels read well. */
export function niceMaxCents(maxCents: number): number {
  const dollars = Math.max(maxCents / 100, 10);
  const magnitude = 10 ** Math.floor(Math.log10(dollars));
  const n = dollars / magnitude;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return Math.round(step * magnitude * 100);
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
