// KY-01 (a key is shown once and only its hash is kept) and TR-01 (Free and Plus).
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const audit = vi.hoisted(() => ({ fail: false }));
vi.mock("../../src/server/audit", async (orig) => {
  const real = await orig<typeof import("../../src/server/audit")>();
  return { ...real, writeAudit: (...a: Parameters<typeof real.writeAudit>) => { if (audit.fail) throw new Error("forced audit failure"); return real.writeAudit(...a); } };
});

import { sql } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { apiKeys, organizations, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { listAudit } from "../../src/server/audit/queries";
import { createApiKey, generateKey, hashKey, KEY_SHAPE, listApiKeys, MAX_ACTIVE_KEYS, revokeApiKey } from "../../src/server/apikeys/keys";
import { AppError } from "../../src/server/http/errors";
import { can } from "../../src/server/permissions";
import { FEATURES, getTier, hasFeature, PlanRequiredError, requireFeature } from "../../src/server/tiers/features";
import { changeTier } from "../../src/server/tiers/plan";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `key${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
async function mkOrg(tier: "free" | "plus" = "plus") {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, tier }).returning();
  orgIds.push(o.id);
  return o.id;
}
async function mkAdmin(orgId: string) {
  const [u] = await db.insert(users).values({ organizationId: orgId, email: `${tag}-${++n}@example.com`, passwordHash: "hash", role: "admin" }).returning();
  return u.id;
}
const code = async (p: Promise<unknown>) => {
  try { await p; return "no error"; } catch (e) {
    if (e instanceof AppError) return e.code;
    return (e as Error).name === "ZodError" ? "invalid" : `other: ${(e as Error).message}`;
  }
};
const lookup = async (hash: string) => (await db.execute(sql`select * from api_key_lookup(${hash})`)).rows as { revoked_at: Date | null }[];

beforeEach(() => { audit.fail = false; });
afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("KY-01 keys", () => {
  it("makes a key of the right shape from random characters, never the same twice", () => {
    const keys = Array.from({ length: 200 }, generateKey);
    expect(keys.every((k) => KEY_SHAPE.test(k))).toBe(true);
    expect(new Set(keys).size).toBe(200);
    expect(hashKey("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); // SHA-256 of "abc"
    // every character of the alphabet turns up, so nothing is stuck on a few characters
    expect(new Set(keys.join("").replaceAll("syn_live_", "")).size).toBeGreaterThan(55);
  });

  it("returns the full key once; the database holds only the hash and the first characters", async () => {
    const o = await mkOrg(); const admin = await mkAdmin(o);
    const { key, apiKey } = await createApiKey(o, admin, { name: "  CRM sync ", scopes: ["donors:read", "donors:read", "gifts:read"] });
    expect(key).toMatch(KEY_SHAPE);
    expect(apiKey).toMatchObject({ name: "CRM sync", scopes: ["donors:read", "gifts:read"], lastUsedAt: null, revokedAt: null, keyPrefix: key.slice(0, 13) });
    expect(Object.keys(apiKey).sort()).toEqual(["createdAt", "id", "keyPrefix", "lastUsedAt", "name", "revokedAt", "scopes"]);

    const [row] = await withTenant(o, (tx) => tx.select().from(apiKeys).where(eq(apiKeys.id, apiKey.id)));
    expect(row.keyHash).toBe(hashKey(key));
    expect(JSON.stringify(row)).not.toContain(key); // the key is nowhere in the row
    expect(row.createdBy).toBe(admin);

    // the list never holds the key or the hash
    const list = await listApiKeys(o);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(key);
    expect(JSON.stringify(list)).not.toContain(row.keyHash);

    // the audit entry holds the name, prefix and scopes, not the key and not the hash
    const [entry] = (await listAudit(o)).entries;
    expect(entry).toMatchObject({ action: "api_key.created", entityType: "api_key", entityId: apiKey.id, after: { name: "CRM sync", keyPrefix: key.slice(0, 13), scopes: ["donors:read", "gifts:read"] } });
    expect(JSON.stringify(entry)).not.toContain(key);
    expect(JSON.stringify(entry)).not.toContain(row.keyHash);
    expect(JSON.stringify(entry)).not.toContain(key.slice(13)); // none of the secret part
  });

  it("refuses a missing name, no permissions, an unknown permission and too many keys", async () => {
    const o = await mkOrg(); const admin = await mkAdmin(o);
    expect(await code(createApiKey(o, admin, { name: "  ", scopes: ["donors:read"] }))).toBe("invalid");
    expect(await code(createApiKey(o, admin, { name: "x".repeat(61), scopes: ["donors:read"] }))).toBe("invalid");
    expect(await code(createApiKey(o, admin, { name: "x", scopes: [] }))).toBe("invalid");
    expect(await code(createApiKey(o, admin, { name: "x", scopes: ["donors:delete"] }))).toBe("invalid");
    expect(await code(createApiKey(o, admin, { name: "x" }))).toBe("invalid");
    await withTenant(o, (tx) => tx.insert(apiKeys).values(Array.from({ length: MAX_ACTIVE_KEYS }, (_, i) => ({ organizationId: o, name: `k${i}`, keyPrefix: "syn_live_xxxx", keyHash: `${tag}-many-${i}`, scopes: ["donors:read"] }))));
    expect(await code(createApiKey(o, admin, { name: "one too many", scopes: ["donors:read"] }))).toBe("conflict");
    expect(await listApiKeys(o)).toHaveLength(MAX_ACTIVE_KEYS);
  });

  it("if the audit entry cannot be written the key is not created", async () => {
    const o = await mkOrg(); const admin = await mkAdmin(o);
    audit.fail = true;
    expect(await code(createApiKey(o, admin, { name: "x", scopes: ["donors:read"] }))).toMatch(/forced/);
    audit.fail = false;
    expect(await listApiKeys(o)).toHaveLength(0);
  });

  it("a revoked key stops working at once (its hash lookup says revoked), the entry has no secret, and a second revoke is refused", async () => {
    const o = await mkOrg(); const admin = await mkAdmin(o);
    const { key, apiKey } = await createApiKey(o, admin, { name: "Temp", scopes: ["donors:read"] });
    expect((await lookup(hashKey(key)))[0].revoked_at).toBeNull();
    const revoked = await revokeApiKey(o, admin, apiKey.id);
    expect(revoked.revokedAt).toBeInstanceOf(Date);
    expect((await lookup(hashKey(key)))[0].revoked_at).not.toBeNull();
    expect(await code(revokeApiKey(o, admin, apiKey.id))).toBe("conflict");
    const entries = (await listAudit(o)).entries;
    expect(entries.map((e) => e.action)).toEqual(["api_key.revoked", "api_key.created"]);
    expect(JSON.stringify(entries)).not.toContain(key.slice(13));
    expect(JSON.stringify(entries)).not.toContain(hashKey(key));
  });

  it("another organisation's key is a 404 to revoke, and is not in the list", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const adminA = await mkAdmin(a); const adminB = await mkAdmin(b);
    const { apiKey } = await createApiKey(a, adminA, { name: "A's", scopes: ["donors:read"] });
    expect(await code(revokeApiKey(b, adminB, apiKey.id))).toBe("not_found");
    expect(await code(revokeApiKey(b, adminB, "00000000-0000-4000-8000-000000000000"))).toBe("not_found");
    expect(await listApiKeys(b)).toHaveLength(0);
    expect((await listApiKeys(a))[0].revokedAt).toBeNull();
  });

  it("only an admin may manage keys", () => {
    expect(can("admin", "api_key.manage")).toBe(true);
    for (const role of ["finance", "fundraiser", "viewer"]) expect(can(role, "api_key.manage")).toBe(false);
  });
});

describe("TR-01 Free and Plus", () => {
  it("the one table: Free has none of the Plus features, Plus has all", () => {
    for (const f of FEATURES) { expect(hasFeature("free", f)).toBe(false); expect(hasFeature("plus", f)).toBe(true); }
    expect(hasFeature("gold", "api")).toBe(false); // an unknown plan gets nothing
  });

  it("a Free organisation gets 403 'This is a Plus feature' on creating and listing keys, and Plus gets through", async () => {
    const free = await mkOrg("free"); const adminF = await mkAdmin(free);
    for (const attempt of [createApiKey(free, adminF, { name: "x", scopes: ["donors:read"] }), listApiKeys(free), requireFeature(free, "api")]) {
      const e = await attempt.then(() => null, (x: unknown) => x);
      expect(e).toBeInstanceOf(PlanRequiredError);
      expect(e).toMatchObject({ status: 403, code: "forbidden", message: "This is a Plus feature", fields: { feature: "api" } });
    }
    const plus = await mkOrg("plus"); const adminP = await mkAdmin(plus);
    await expect(requireFeature(plus, "api")).resolves.toBeUndefined();
    expect((await createApiKey(plus, adminP, { name: "ok", scopes: ["donors:read"] })).key).toMatch(KEY_SHAPE);
  });

  it("an organisation that went back to Free can still revoke a key it made on Plus", async () => {
    const o = await mkOrg("plus"); const admin = await mkAdmin(o);
    const { apiKey } = await createApiKey(o, admin, { name: "Old", scopes: ["donors:read"] });
    await changeTier(o, admin, { tier: "free" });
    expect((await revokeApiKey(o, admin, apiKey.id)).revokedAt).not.toBeNull();
    expect(await code(listApiKeys(o))).toBe("forbidden");
  });

  it("switching the plan changes what is allowed at once, is audited with before and after, and a repeat or bad value is refused", async () => {
    const o = await mkOrg("free"); const admin = await mkAdmin(o);
    expect(await getTier(o)).toBe("free");
    expect(await changeTier(o, admin, { tier: "plus" })).toEqual({ tier: "plus" });
    await expect(requireFeature(o, "custom_domain")).resolves.toBeUndefined();
    expect(await code(changeTier(o, admin, { tier: "plus" }))).toBe("conflict");
    expect(await code(changeTier(o, admin, { tier: "gold" }))).toBe("invalid");
    expect(await code(changeTier(o, admin, {}))).toBe("invalid");
    await changeTier(o, admin, { tier: "free" });
    expect(await code(requireFeature(o, "custom_domain"))).toBe("forbidden");
    const entries = (await listAudit(o)).entries;
    expect(entries.map((e) => [e.action, e.before, e.after])).toEqual([
      ["tier.changed", { tier: "plus" }, { tier: "free" }],
      ["tier.changed", { tier: "free" }, { tier: "plus" }],
    ]);
    expect(entries[0]).toMatchObject({ entityType: "organization", entityId: o });
  });

  it("if the audit entry cannot be written, the plan does not change", async () => {
    const o = await mkOrg("free"); const admin = await mkAdmin(o);
    audit.fail = true;
    expect(await code(changeTier(o, admin, { tier: "plus" }))).toMatch(/forced/);
    audit.fail = false;
    expect(await getTier(o)).toBe("free");
  });

  it("only an admin may switch the plan", () => {
    expect(can("admin", "billing.manage")).toBe(true);
    for (const role of ["finance", "fundraiser", "viewer"]) expect(can(role, "billing.manage")).toBe(false);
  });
});
