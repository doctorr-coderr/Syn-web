// Money helpers. Every amount in Syn is an integer number of cents (SDS D-06).
// Nothing in this file uses floating point arithmetic on money.

/** Format integer cents for display: 1000001 -> "$10,000.01", -29 -> "-$0.29". */
export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError("formatCents expects an integer number of cents");
  }
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100); // exact for integers
  const rest = abs % 100;
  const grouped = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}$${grouped}.${String(rest).padStart(2, "0")}`;
}

/**
 * Parse text typed by a person into integer cents, or return null if it is not a
 * valid positive-or-zero amount. Works on the digits only, so there is no float step.
 *
 * Accepts: "100", "100.5", "100.50", "$1,000.01", " 12. ", ".5"
 * Rejects: "", "abc", "-5", "1.234" (more than 2 decimals), "1,00", "1e3"
 */
export function parseDollarsToCents(input: string): number | null {
  const text = input.trim().replace(/^\$\s*/, "");
  if (text === "") return null;

  // Whole part: plain digits, or digits grouped by commas in threes. Decimal part: 0-2 digits.
  const match = /^(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{0,2}))?$/.exec(text);
  if (!match) return null;

  const [, wholeRaw, fracRaw] = match;
  if (wholeRaw === undefined && !fracRaw) return null; // just "." or nothing usable

  const whole = wholeRaw ? wholeRaw.replace(/,/g, "") : "0";
  const frac = (fracRaw ?? "").padEnd(2, "0");
  const cents = Number(whole) * 100 + Number(frac);

  return Number.isSafeInteger(cents) ? cents : null;
}

/** Cents as plain text for a form box: 2500 -> "25", 1050 -> "10.50". Integer arithmetic only. */
export function centsToInput(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError("centsToInput expects non-negative whole cents");
  const rest = cents % 100;
  return `${Math.trunc(cents / 100)}${rest === 0 ? "" : "." + String(rest).padStart(2, "0")}`;
}
