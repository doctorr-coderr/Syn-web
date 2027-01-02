import { afterAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { auditLog, customDomains, organizations, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { createCampaign, publishCampaign } from "../../src/server/campaigns/campaigns";
import { addDomain, getDomain, removeDomain, verifyDomain } from "../../src/server/domains";
import { databaseRoutingDeps, clearDomainLookupCache } from "../../src/server/domains/lookup";
import { decideRoute } from "../../src/server/domains/routing";
import { can } from "../../src/server/permissions";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `dom${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
async function mkOrg(tier: "free" | "plus" = "plus") {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, tier }).returning();
  orgIds.push(o.id);
  const [u] = await db.insert(users).values({ organizationId: o.id, email: `${tag}-${n}@x.org`, passwordHash: "x", role: "admin" }).returning();
  return { id: o.id, actor: { userId: u.id } };
}
const host = (s: string) => `${s}-${tag}.example.org`;
const codeOf = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code ?? "other"; } };
const audit = (orgId: string, action: string) => withTenant(orgId, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.organizationId, orgId), eq(auditLog.action, action as never))));

afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("DM-01 adding and verifying a domain", () => {
  it("add -> record to publish -> verify with the right TXT record -> audited", async () => {
    const o = await mkOrg();
    const added = await addDomain(o.id, o.actor, host("a").toUpperCase());
    expect(added).toMatchObject({ hostname: host("a"), verified: false, recordName: `_syn-verify.${host("a")}` });
    expect(added.recordValue).toMatch(/^[0-9a-f]{32}$/);
    // no record yet, or the wrong one: still unverified
    expect(await codeOf(verifyDomain(o.id, o.actor, async () => []))).toBe("invalid");
    expect(await codeOf(verifyDomain(o.id, o.actor, async () => ["something-else"]))).toBe("invalid");
    expect((await getDomain(o.id))?.verified).toBe(false);
    const seen: string[] = [];
    const ok = await verifyDomain(o.id, o.actor, async (name) => { seen.push(name); return ["other", ` ${added.recordValue} `]; });
    expect(seen).toEqual([`_syn-verify.${host("a")}`]);
    expect(ok.verified).toBe(true);
    expect(await audit(o.id, "domain.added")).toHaveLength(1);
    expect(await audit(o.id, "domain.verified")).toHaveLength(1);
  });

  it("one per organisation, and a name cannot be taken twice", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    await addDomain(a.id, a.actor, host("b"));
    expect(await codeOf(addDomain(a.id, a.actor, host("b2")))).toBe("conflict");
    expect(await codeOf(addDomain(b.id, b.actor, host("b")))).toBe("conflict");
    expect(await getDomain(b.id)).toBeNull();
  });

  it("is a Plus feature to add or verify, but anyone can remove", async () => {
    const o = await mkOrg("free");
    expect(await codeOf(addDomain(o.id, o.actor, host("c")))).toBe("forbidden");
    expect(await codeOf(verifyDomain(o.id, o.actor, async () => []))).toBe("forbidden");
    // an organisation that added a domain on Plus and then dropped to Free can still take it off
    await db.update(organizations).set({ tier: "plus" }).where(eq(organizations.id, o.id));
    await addDomain(o.id, o.actor, host("c"));
    await db.update(organizations).set({ tier: "free" }).where(eq(organizations.id, o.id));
    await removeDomain(o.id, o.actor);
    expect(await getDomain(o.id)).toBeNull();
    expect(await audit(o.id, "domain.removed")).toHaveLength(1);
    expect(await codeOf(removeDomain(o.id, o.actor))).toBe("not_found");
  });

  it("refuses bad names with a field error", async () => {
    const o = await mkOrg();
    expect(await codeOf(addDomain(o.id, o.actor, "https://x.example.org"))).toBe("invalid");
    expect(await getDomain(o.id)).toBeNull();
  });

  it("only admins may manage it", () => {
    expect(can("admin", "domain.manage")).toBe(true);
    for (const r of ["finance", "fundraiser", "viewer", "volunteer"] as const) expect(can(r, "domain.manage")).toBe(false);
  });
});

describe("DM-02 routing against the real database", () => {
  it("serves only verified domains, only that organisation's published campaigns", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const ca = await createCampaign(a.id, { title: `A ${tag}`, story: "s", suggestedAmountsCents: [2500] });
    await publishCampaign(a.id, ca.id);
    const cb = await createCampaign(b.id, { title: `B ${tag}`, story: "s", suggestedAmountsCents: [2500] });
    await publishCampaign(b.id, cb.id);
    const draft = await createCampaign(a.id, { title: `Draft ${tag}`, story: "s", suggestedAmountsCents: [2500] });
    const d = await addDomain(a.id, a.actor, host("r"));
    const route = async (path: string) => { clearDomainLookupCache(); return decideRoute(host("r"), path, ["localhost"], databaseRoutingDeps); };

    expect(await route("/")).toEqual({ kind: "notFound" }); // not verified yet
    await verifyDomain(a.id, a.actor, async () => [d.recordValue]);
    expect(await route("/")).toEqual({ kind: "rewrite", path: `/c/${ca.slug}` });
    expect(await route(`/${ca.slug}`)).toEqual({ kind: "rewrite", path: `/c/${ca.slug}` });
    expect(await route(`/${cb.slug}`)).toEqual({ kind: "notFound" }); // another organisation's campaign
    expect(await route(`/${draft.slug}`)).toEqual({ kind: "notFound" }); // not published
    expect(await route("/dashboard")).toEqual({ kind: "notFound" });

    await removeDomain(a.id, a.actor);
    expect(await route("/")).toEqual({ kind: "notFound" });
  });

  it("the lookups answer nothing about other tables and the app role cannot read custom_domains directly", async () => {
    expect((await db.execute(sql`select domain_is_verified('nobody.example.org') as ok`)).rows[0]).toEqual({ ok: false });
    expect(await db.select().from(customDomains)).toHaveLength(0);
  });
});
