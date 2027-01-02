import { describe, expect, it } from "vitest";
import { normaliseHostname } from "../../src/server/domains/hostname";
import { decideRoute, type RoutingDeps } from "../../src/server/domains/routing";

const own = "syn.example.org";
const bad = (raw: unknown) => { try { normaliseHostname(raw, own); return null; } catch (e) { return (e as { fields?: Record<string, string> }).fields?.hostname ?? "no field"; } };

describe("DM-01 hostname rules", () => {
  it("cleans up case and a trailing dot", () => {
    expect(normaliseHostname("  Give.Example.ORG. ", own)).toBe("give.example.org");
    expect(normaliseHostname("xn--bcher-kva.example", own)).toBe("xn--bcher-kva.example");
  });
  it.each<[unknown, string]>([
    ["https://give.example.org", "scheme"], ["give.example.org/path", "path"], ["give.example.org:8080", "port"], ["user@give.example.org", "at"],
    ["give example.org", "space"], ["", "empty"], [undefined, "not text"], [42, "number"], ["10.0.0.1", "ip"], ["[::1]", "ipv6"],
    ["localhost", "localhost"], ["give", "one label"], ["a.local", ".local"], ["a.internal", ".internal"], ["app.localhost", ".localhost"],
    ["-bad.example.org", "leading hyphen"], ["bad-.example.org", "trailing hyphen"], ["a..b.org", "empty label"], ["give.example.123", "numeric tld"],
    ["give_x.example.org", "underscore"], [`${"a".repeat(64)}.example.org`, "label too long"], [`${"a.".repeat(130)}org`, "name too long"],
    [own, "Syn itself"], [`give.${own}`, "under Syn"],
  ])("refuses %s (%s)", (raw) => { expect(bad(raw)).not.toBeNull(); });
});

function deps(over: Partial<RoutingDeps> = {}): RoutingDeps {
  return {
    isVerified: async (h) => h === "give.example.org",
    defaultSlug: async () => "newest",
    servesSlug: async (_h, s) => s === "newest" || s === "other",
    ...over,
  };
}
const go = (host: string | null, path: string, d = deps()) => decideRoute(host, path, [own, "localhost"], d);

describe("DM-02 routing decisions", () => {
  it("Syn's own hosts pass straight through, with or without a port", async () => {
    for (const h of [own, "localhost:3000", "LOCALHOST", null]) expect(await go(h, "/dashboard")).toEqual({ kind: "pass" });
  });
  it("an unknown or unverified host is a 404 for every path", async () => {
    for (const p of ["/", "/dashboard", "/api/v1/gifts", "/newest"]) expect(await go("evil.example.com", p)).toEqual({ kind: "notFound" });
  });
  it("a verified host shows the newest campaign at / and the named ones at /<slug>", async () => {
    expect(await go("give.example.org", "/")).toEqual({ kind: "rewrite", path: "/c/newest" });
    expect(await go("Give.Example.org:443", "/other")).toEqual({ kind: "rewrite", path: "/c/other" });
    expect(await go("give.example.org", "/other/")).toEqual({ kind: "rewrite", path: "/c/other" });
    expect(await go("give.example.org", "/other/thanks")).toEqual({ kind: "rewrite", path: "/c/other/thanks" });
    expect(await go("give.example.org", "/c/other")).toEqual({ kind: "rewrite", path: "/c/other" });
  });
  it("a verified host with no published campaign is a 404 at /", async () => {
    expect(await go("give.example.org", "/", deps({ defaultSlug: async () => null }))).toEqual({ kind: "notFound" });
  });
  it("a verified host never reaches the workspace, the private API, or another organisation's campaign", async () => {
    for (const p of ["/dashboard", "/gifts", "/settings/domain", "/login", "/api/v1/gifts", "/api/v1/org/domain", "/api/v1/webhooks/stripe", "/unknown-slug", "/other/extra", "/a/b/c", "/%2e%2e/dashboard", "/Bad_Slug"]) {
      expect(await go("give.example.org", p)).toEqual({ kind: "notFound" });
    }
  });
  it("the assets and the public API the donate form needs pass through", async () => {
    for (const p of ["/_next/static/chunk.js", "/api/v1/public/campaigns/other/checkout", "/api/v1/public/gifts/abc/status", "/favicon.ico", "/embed.js"]) {
      expect(await go("give.example.org", p)).toEqual({ kind: "pass" });
    }
  });
});
