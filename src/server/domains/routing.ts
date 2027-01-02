// What to do with a request that arrives on a host name. Pure: the database is reached only through `deps`.
//   - Syn's own hosts            -> pass (the normal app)
//   - a host that is not verified -> 404 (an unverified domain is never served)
//   - a verified custom domain    -> only that organisation's published campaigns, nothing else
export type Decision = { kind: "pass" } | { kind: "rewrite"; path: string } | { kind: "notFound" };

export type RoutingDeps = {
  isVerified(host: string): Promise<boolean>;
  defaultSlug(host: string): Promise<string | null>;
  servesSlug(host: string, slug: string): Promise<boolean>;
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Files the public pages need. The donate form talks to the public API only.
const PASS_PREFIXES = ["/_next/", "/api/v1/public/"];
const PASS_EXACT = new Set(["/favicon.ico", "/embed.js"]);

export function stripPort(hostHeader: string): string {
  return hostHeader.trim().toLowerCase().replace(/:\d+$/, "");
}

export async function decideRoute(hostHeader: string | null, pathname: string, ownHosts: readonly string[], deps: RoutingDeps): Promise<Decision> {
  const host = stripPort(hostHeader ?? "");
  if (!host || ownHosts.includes(host)) return { kind: "pass" };
  if (!(await deps.isVerified(host))) return { kind: "notFound" };

  if (PASS_EXACT.has(pathname) || PASS_PREFIXES.some((p) => pathname.startsWith(p))) return { kind: "pass" };

  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (path === "/") {
    const slug = await deps.defaultSlug(host);
    return slug ? { kind: "rewrite", path: `/c/${slug}` } : { kind: "notFound" };
  }
  const m = /^\/(?:c\/)?([^/]+)(\/thanks)?$/.exec(path);
  if (!m || !SLUG.test(m[1])) return { kind: "notFound" };
  if (!(await deps.servesSlug(host, m[1]))) return { kind: "notFound" };
  return { kind: "rewrite", path: `/c/${m[1]}${m[2] ?? ""}` };
}
