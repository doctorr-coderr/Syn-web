// The three database questions the proxy asks. They go through SECURITY DEFINER functions because at that moment no
// organisation is known yet. Answers are cached for a few seconds so a page view is not three queries.
import { sql } from "drizzle-orm";
import { db } from "../db/client";
import type { RoutingDeps } from "./routing";

const TTL_MS = 10_000;
const MAX = 500;
const cache = new Map<string, { at: number; value: unknown }>();

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T;
  const value = await load();
  if (cache.size >= MAX) cache.clear();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function clearDomainLookupCache(): void { cache.clear(); }

export const databaseRoutingDeps: RoutingDeps = {
  isVerified: (host) => cached(`v:${host}`, async () => {
    const r = await db.execute<{ ok: boolean }>(sql`select domain_is_verified(${host}) as ok`);
    return r.rows[0]?.ok === true;
  }),
  defaultSlug: (host) => cached(`d:${host}`, async () => {
    const r = await db.execute<{ slug: string | null }>(sql`select domain_default_slug(${host}) as slug`);
    return r.rows[0]?.slug ?? null;
  }),
  servesSlug: (host, slug) => cached(`s:${host}:${slug}`, async () => {
    const r = await db.execute<{ ok: boolean }>(sql`select domain_serves_slug(${host}, ${slug}) as ok`);
    return r.rows[0]?.ok === true;
  }),
};
