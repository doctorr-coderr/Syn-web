import { afterAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { apiKeys, campaigns, customDomains, donors, gifts, organizations, subscriptions } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { AUDIT_ACTIONS } from "../../src/server/audit";
import { can } from "../../src/server/permissions";
import { FEATURES, getTier, hasFeature, PlanRequiredError, requireFeature } from "../../src/server/tiers/features";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `p7f${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
async function mkOrg(tier: "free" | "plus" = "free") {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, tier }).returning();
  orgIds.push(o.id);
  return o.id;
}
const rows = async (orgId: string, q: (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<unknown[]>) => withTenant(orgId, q);
const err = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e as Error & { cause?: { code?: string } }; } };
const lookup = async (hash: string) => (await db.execute(sql`select * from api_key_lookup(${hash})`)).rows as { id: string; organization_id: string; scopes: string[]; revoked_at: Date | null }[];

afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("subscriptions", () => {
  it("are private to the organisation and a gift can point at one", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const sub = await withTenant(a, async (tx) => {
      const [d] = await tx.insert(donors).values({ organizationId: a, name: "Monthly Mo", email: "mo@x.org" }).returning();
      const [s] = await tx.insert(subscriptions).values({
        organizationId: a, donorId: d.id, stripeSubscriptionId: `sub_${tag}`, stripeCustomerId: "cus_1", amountCents: 2500, interval: "month",
      }).returning();
      await tx.insert(gifts).values({ organizationId: a, donorId: d.id, subscriptionId: s.id, amountCents: 2500, status: "succeeded", source: "online", stripeInvoice: `in_${tag}` });
      return s;
    });
    expect(sub).toMatchObject({ status: "active", coverFees: false, canceledAt: null });
    expect(await rows(b, (tx) => tx.select().from(subscriptions))).toHaveLength(0);
    expect(await rows(a, (tx) => tx.select().from(gifts).where(eq(gifts.subscriptionId, sub.id)))).toHaveLength(1);
    // B cannot write into A, and the Stripe subscription id is unique.
    expect(await err(withTenant(b, (tx) => tx.insert(subscriptions).values({ organizationId: a, stripeSubscriptionId: "sub_x", stripeCustomerId: "c", amountCents: 100, interval: "year" })))).not.toBeNull();
    expect((await err(withTenant(a, (tx) => tx.insert(subscriptions).values({ organizationId: a, stripeSubscriptionId: `sub_${tag}`, stripeCustomerId: "c", amountCents: 100, interval: "year" }))))?.cause?.code).toBe("23505");
    // a gift cannot point at a subscription that does not exist
    expect((await err(withTenant(a, (tx) => tx.insert(gifts).values({ organizationId: a, amountCents: 100, status: "succeeded", source: "online", subscriptionId: "00000000-0000-4000-8000-000000000000" }))))?.cause?.code).toBe("23503");
  });
});

describe("api keys", () => {
  it("are private to the organisation and found by hash through the narrow lookup", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const hash = `${tag}-hash-a`;
    await withTenant(a, (tx) => tx.insert(apiKeys).values({ organizationId: a, name: "CRM", keyPrefix: "syn_live_ab12", keyHash: hash, scopes: ["donors:read"] }));
    expect(await rows(b, (tx) => tx.select().from(apiKeys))).toHaveLength(0);
    const found = await lookup(hash);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ organization_id: a, scopes: ["donors:read"], revoked_at: null });
    expect(Object.keys(found[0]).sort()).toEqual(["id", "organization_id", "revoked_at", "scopes"]); // never the hash or the name
    expect(await lookup("nope")).toHaveLength(0);
    // the app role cannot read the table without an organisation
    expect(await db.select().from(apiKeys).where(eq(apiKeys.keyHash, hash))).toHaveLength(0);
    expect((await err(withTenant(a, (tx) => tx.insert(apiKeys).values({ organizationId: b, name: "x", keyPrefix: "p", keyHash: `${tag}-other` }))))).not.toBeNull();
    expect((await err(withTenant(a, (tx) => tx.insert(apiKeys).values({ organizationId: a, name: "dup", keyPrefix: "p", keyHash: hash }))))?.cause?.code).toBe("23505");
  });

  it("api_key_touch records use at most once a minute", async () => {
    const a = await mkOrg();
    const [k] = await withTenant(a, (tx) => tx.insert(apiKeys).values({ organizationId: a, name: "k", keyPrefix: "p", keyHash: `${tag}-touch` }).returning());
    expect(k.lastUsedAt).toBeNull();
    await db.execute(sql`select api_key_touch(${k.id})`);
    const first = (await rows(a, (tx) => tx.select().from(apiKeys)))[0] as typeof k;
    expect(first.lastUsedAt).not.toBeNull();
    await db.execute(sql`select api_key_touch(${k.id})`);
    const second = (await rows(a, (tx) => tx.select().from(apiKeys)))[0] as typeof k;
    expect(second.lastUsedAt!.getTime()).toBe(first.lastUsedAt!.getTime());
  });
});

describe("custom domains", () => {
  it("one per organisation, unique, lower-case, private to the organisation", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const host = `give-${tag}.example.org`;
    await withTenant(a, (tx) => tx.insert(customDomains).values({ organizationId: a, hostname: host, verificationToken: "tok" }));
    expect(await rows(b, (tx) => tx.select().from(customDomains))).toHaveLength(0);
    expect((await err(withTenant(a, (tx) => tx.insert(customDomains).values({ organizationId: a, hostname: `x-${host}`, verificationToken: "t" }))))?.cause?.code).toBe("23505");
    expect((await err(withTenant(b, (tx) => tx.insert(customDomains).values({ organizationId: b, hostname: host, verificationToken: "t" }))))?.cause?.code).toBe("23505");
    expect((await err(withTenant(b, (tx) => tx.insert(customDomains).values({ organizationId: b, hostname: "UPPER.example.org", verificationToken: "t" }))))?.cause?.code).toBe("23514");
  });

  it("are served only when verified, and only with the organisation's own published campaigns", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const host = `serve-${tag}.example.org`;
    const mk = (orgId: string, slug: string, status: "draft" | "published", at?: Date) =>
      withTenant(orgId, (tx) => tx.insert(campaigns).values({ organizationId: orgId, title: slug, slug, story: "s", status, publishedAt: at ?? null, suggestedAmountsCents: [1000] }).returning());
    await mk(a, `${tag}-old`, "published", new Date("2026-01-01"));
    await mk(a, `${tag}-new`, "published", new Date("2026-06-01"));
    await mk(a, `${tag}-draft`, "draft");
    await mk(b, `${tag}-theirs`, "published", new Date("2026-02-01"));
    await withTenant(a, (tx) => tx.insert(customDomains).values({ organizationId: a, hostname: host, verificationToken: "tok" }));

    const ask = async <T,>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows[0] as T;
    expect((await ask<{ v: boolean }>(sql`select domain_is_verified(${host}) v`)).v).toBe(false);
    expect((await ask<{ v: string | null }>(sql`select domain_default_slug(${host}) v`)).v).toBeNull();
    expect((await ask<{ v: boolean }>(sql`select domain_serves_slug(${host}, ${tag + "-new"}) v`)).v).toBe(false);

    await withTenant(a, (tx) => tx.update(customDomains).set({ verifiedAt: new Date() }).where(eq(customDomains.organizationId, a)));
    expect((await ask<{ v: boolean }>(sql`select domain_is_verified(${host.toUpperCase()}) v`)).v).toBe(true);
    expect((await ask<{ v: string }>(sql`select domain_default_slug(${host}) v`)).v).toBe(`${tag}-new`);
    expect((await ask<{ v: boolean }>(sql`select domain_serves_slug(${host}, ${tag + "-old"}) v`)).v).toBe(true);
    expect((await ask<{ v: boolean }>(sql`select domain_serves_slug(${host}, ${tag + "-draft"}) v`)).v).toBe(false); // not published
    expect((await ask<{ v: boolean }>(sql`select domain_serves_slug(${host}, ${tag + "-theirs"}) v`)).v).toBe(false); // another organisation
    expect((await ask<{ v: boolean }>(sql`select domain_is_verified('unknown.example.org') v`)).v).toBe(false);
  });
});

describe("tiers", () => {
  it("Free has none of the Plus features and Plus has all of them", () => {
    for (const f of FEATURES) { expect(hasFeature("free", f)).toBe(false); expect(hasFeature("plus", f)).toBe(true); }
    expect(hasFeature("nonsense", "api")).toBe(false);
  });
  it("requireFeature lets Plus through and refuses Free with a 403 that names the feature", async () => {
    const free = await mkOrg("free");
    const plus = await mkOrg("plus");
    expect(await getTier(free)).toBe("free");
    await expect(requireFeature(plus, "recurring")).resolves.toBeUndefined();
    const e = await err(requireFeature(free, "recurring"));
    expect(e).toBeInstanceOf(PlanRequiredError);
    expect(e).toMatchObject({ code: "forbidden", status: 403, message: "This is a Plus feature", fields: { feature: "recurring" } });
    await db.update(organizations).set({ tier: "plus" }).where(eq(organizations.id, free));
    await expect(requireFeature(free, "recurring")).resolves.toBeUndefined(); // read fresh each time, so a switch applies at once
    await expect(requireFeature("00000000-0000-4000-8000-000000000000", "api")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("permissions and audit names", () => {
  it("recurring.manage is admin and finance; domain.manage and api_key.manage are admin only", () => {
    expect(["admin", "finance", "fundraiser", "viewer"].map((r) => can(r, "recurring.manage"))).toEqual([true, true, false, false]);
    for (const a of ["domain.manage", "api_key.manage"] as const) expect(["admin", "finance", "fundraiser", "viewer"].map((r) => can(r, a))).toEqual([true, false, false, false]);
  });
  it("has no duplicate audit action names and includes the Phase 7 ones", () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const a of ["gift.refund_requested", "subscription.created", "subscription.canceled", "domain.verified", "api_key.created", "api_key.revoked", "tier.changed"]) expect(AUDIT_ACTIONS).toContain(a);
  });
});
