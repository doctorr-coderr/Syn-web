import { timingSafeEqual } from "node:crypto";

/** True only when JOBS_SECRET is set AND the header equals it. An empty or missing secret never matches. */
export function jobsSecretMatches(header: string | null): boolean {
  const expected = process.env.JOBS_SECRET ?? "";
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
