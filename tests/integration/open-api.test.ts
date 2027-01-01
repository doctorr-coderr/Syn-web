// KY-02 (scopes, organisations, bad keys), KY-03 (upsert rule and the rate limit), AP-01 (Free organisations).
// The route files only connect a handler to an address, so these tests run the same handlers through runOpenRequest.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { apiKeys, donors, gifts, organizations, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { withErrorHandling } from "../../src/server/http/handler";
import { createApiKey, revokeApiKey } from "../../src/server/apikeys/keys";
import { runOpenRequest, type Scope } from "../../src/server/apikeys/guard";
import { createDonorHandler, getDonorHandler, listDonorsHandler, listGiftsHandler } from "../../src/server/apikeys/open-handlers";
import { LIMIT_PER_MINUTE, resetRateLimits } from "../../src/server/apikeys/rate-limit";
import { changeTier } from "../../src/server/tiers/plan";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `open${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
async function mkOrg(tier: "free" | "plus" = "plus") {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, tier }).returning();
  orgIds.push(o.id);
  const [u] = await db.insert(users).values({ organizationId: o.id, email: `${tag}-${++n}@example.com`, passwordHash: "hash", role: "admin" }).returning();
  return { id: o.id, admin: u.id };
}
type Org = Awaited<ReturnType<typeof mkOrg>>;
const mkKey = async (o: Org, scopes: string[], name = "test") => createApiKey(o.id, o.admin, { name, scopes });
const mkDonor = (orgId: string, name: string, email: string | null = null) =>
  withTenant(orgId, async (tx) => (await tx.insert(donors).values({ organizationId: orgId, name, email, consentEmail: true, consentSms: true }).returning())[0]);

type Handler = Parameters<typeof runOpenRequest>[2];
const T0 = 1_800_000_000_000;
async function call(key: string | null, scope: Scope, handler: Handler, { path = "/api/v1/open/donors", method = "GET", body, now = T0, header }: { path?: string; method?: string; body?: unknown; now?: number; header?: string } = {}) {
  const headers: Record<string, string> = {};
  if (header !== undefined) headers.authorization = header; else if (key) headers.authorization = `Bearer ${key}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  // withErrorHandling is what every route is wrapped in: it turns thrown errors into the standard error answer.
  const res = await withErrorHandling(() => runOpenRequest(req, scope, handler, now))(req, {});
  return { status: res.status, body: await res.json() as Record<string, unknown>, headers: res.headers };
}
const listDonors = (key: string | null, q = "", o = {}) => call(key, "donors:read", listDonorsHandler, { path: `/api/v1/open/donors${q}`, ...o });
const postDonor = (key: string | null, body: unknown, o = {}) => call(key, "donors:write", createDonorHandler, { method: "POST", body, ...o });

beforeEach(() => resetRateLimits());
afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("KY-02 scopes, organisations and bad keys", () => {
  it("enforces scopes per route: each key does only what it was given", async () => {
    const o = await mkOrg(); const d = await mkDonor(o.id, "Dana");
    const read = (await mkKey(o, ["donors:read"])).key;
    const write = (await mkKey(o, ["donors:write"])).key;
    const gift = (await mkKey(o, ["gifts:read"])).key;
    const ctx = { params: Promise.resolve({ id: d.id }) };
    const getOne = (k: string) => call(k, "donors:read", (r, a) => getDonorHandler(r, a, ctx), { path: `/api/v1/open/donors/${d.id}` });
    const listGifts = (k: string) => call(k, "gifts:read", listGiftsHandler, { path: "/api/v1/open/gifts" });

    expect((await listDonors(read)).status).toBe(200);
    expect((await getOne(read)).status).toBe(200);
    expect((await postDonor(read, { name: "New" })).status).toBe(403);
    expect((await listGifts(read)).status).toBe(403);

    expect((await postDonor(write, { name: "Newer" })).status).toBe(201);
    expect((await listDonors(write)).status).toBe(403); // write does not include read
    expect((await getOne(write)).status).toBe(403);

    expect((await listGifts(gift)).status).toBe(200);
    expect((await listDonors(gift)).status).toBe(403);
    expect((await postDonor(gift, { name: "x" })).status).toBe(403);
    expect((await postDonor(read, { name: "x" })).body).toMatchObject({ error: { code: "forbidden" } });
  });

  it("a key sees only its own organisation's donors and gifts", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const da = await mkDonor(a.id, "Alice A", "alice@a.org"); const db_ = await mkDonor(b.id, "Bea B", "bea@b.org");
    for (const [org, donor] of [[a, da], [b, db_]] as const) {
      await withTenant(org.id, (tx) => tx.insert(gifts).values({ organizationId: org.id, donorId: donor.id, amountCents: 1000, status: "succeeded", source: "offline", receivedOn: "2026-02-01" }));
    }
    const keyA = (await mkKey(a, ["donors:read", "gifts:read"])).key;
    const list = await listDonors(keyA);
    expect((list.body.donors as { name: string }[]).map((x) => x.name)).toEqual(["Alice A"]);
    expect(list.body.total).toBe(1);
    expect((await listDonors(keyA, "?q=Bea")).body.total).toBe(0);
    const other = await call(keyA, "donors:read", (r, au) => getDonorHandler(r, au, { params: Promise.resolve({ id: db_.id }) }), { path: `/api/v1/open/donors/${db_.id}` });
    expect(other.status).toBe(404);
    const gs = await call(keyA, "gifts:read", listGiftsHandler, { path: "/api/v1/open/gifts" });
    expect(gs.body.total).toBe(1);
    expect(((gs.body.gifts as { donorId: string }[])[0]).donorId).toBe(da.id);
    expect((await call(keyA, "gifts:read", listGiftsHandler, { path: `/api/v1/open/gifts?donorId=${db_.id}` })).body.total).toBe(0);
    // a write through A's key lands in A, even if the body names B's donor email
    const w = (await mkKey(a, ["donors:write"])).key;
    const posted = await postDonor(w, { name: "Other Bea", email: "bea@b.org" });
    expect(posted.status).toBe(201); // not a match: B's donor is invisible to A
    expect(await withTenant(b.id, (tx) => tx.select().from(donors))).toHaveLength(1);
  });

  it("returns only the fields another tool needs: no consent flags, hashes, import ids or organisation ids", async () => {
    const o = await mkOrg(); await mkDonor(o.id, "Dana", "d@x.org");
    const key = (await mkKey(o, ["donors:read", "gifts:read"])).key;
    const [donor] = (await listDonors(key)).body.donors as Record<string, unknown>[];
    expect(Object.keys(donor).sort()).toEqual(["createdAt", "email", "id", "name", "phone", "tags"]);
    await withTenant(o.id, (tx) => tx.insert(gifts).values({ organizationId: o.id, amountCents: 500, status: "succeeded", source: "offline", receivedOn: "2026-02-01", note: "private note" }));
    const g = await call(key, "gifts:read", listGiftsHandler, { path: "/api/v1/open/gifts" });
    expect(Object.keys((g.body.gifts as object[])[0]).sort()).toEqual(["amountCents", "campaignId", "campaignTitle", "date", "donorId", "id", "source", "status"]);
    expect(JSON.stringify(g.body)).not.toContain("private note");
    expect(JSON.stringify(g.body)).not.toContain(o.id);
  });

  it("a missing, malformed, unknown and revoked key all get the identical 401", async () => {
    const o = await mkOrg();
    const { key, apiKey } = await mkKey(o, ["donors:read"]);
    expect((await listDonors(key)).status).toBe(200);
    await revokeApiKey(o.id, o.admin, apiKey.id);
    const unknown = "syn_live_" + "A".repeat(32);
    const cases = [
      await listDonors(key), // revoked
      await listDonors(unknown), // well-formed, not in the database
      await listDonors("syn_live_short"),
      await listDonors("not-even-close"),
      await listDonors(null), // no header
      await listDonors(null, "", { header: `Basic ${key}` }),
      await listDonors(null, "", { header: "Bearer" }),
      await listDonors(null, "", { header: `Bearer ${key} extra` }),
    ];
    for (const c of cases) expect(c).toMatchObject({ status: 401, body: { error: { code: "unauthorized", message: "Invalid or missing API key" } } });
    expect(new Set(cases.map((c) => JSON.stringify(c.body))).size).toBe(1);
    for (const c of cases) expect(JSON.stringify(c.body)).not.toContain(key.slice(13)); // never echoes the key
  });

  it("a revoked key stops working at once, and the same request with the same key worked a moment before", async () => {
    const o = await mkOrg();
    const { key, apiKey } = await mkKey(o, ["donors:read"]);
    expect((await listDonors(key)).status).toBe(200);
    await revokeApiKey(o.id, o.admin, apiKey.id);
    expect((await listDonors(key)).status).toBe(401);
  });
});

describe("KY-03 upsert rule, limit and last use", () => {
  it("creates a donor (no consent), then fills in the same email without overwriting anything stored", async () => {
    const o = await mkOrg(); const key = (await mkKey(o, ["donors:write", "donors:read"])).key;
    const created = await postDonor(key, { name: "Dana Doe", email: "Dana@Example.com", tags: ["Board"] });
    expect(created).toMatchObject({ status: 201, body: { created: true, donor: { name: "Dana Doe", email: "dana@example.com", phone: null, tags: ["board"] } } });
    const id = (created.body.donor as { id: string }).id;
    const [stored] = await withTenant(o.id, (tx) => tx.select().from(donors).where(eq(donors.id, id)));
    expect([stored.consentEmail, stored.consentSms]).toEqual([false, false]);

    // same person, different case, a different name and new details: the name stays, the empty phone and the new tag are filled in
    const filled = await postDonor(key, { name: "D. Doe-Smith", email: "DANA@example.com", phone: "555-0100", tags: ["donor", "board"] });
    expect(filled).toMatchObject({ status: 200, body: { created: false, donor: { id, name: "Dana Doe", phone: "555-0100", tags: ["board", "donor"] } } });
    // a different phone later does not replace the stored one
    const again = await postDonor(key, { name: "X", email: "dana@example.com", phone: "999-9999" });
    expect(again).toMatchObject({ status: 200, body: { created: false, donor: { id, phone: "555-0100", name: "Dana Doe" } } });
    expect(await withTenant(o.id, (tx) => tx.select().from(donors))).toHaveLength(1);
  });

  it("refuses consent flags and unknown fields, a missing name, and a bad email", async () => {
    const o = await mkOrg(); const key = (await mkKey(o, ["donors:write"])).key;
    for (const body of [{ name: "A", consentEmail: true }, { name: "A", organizationId: o.id }, {}, { name: "  " }, { name: "A", email: "nope" }, { name: "A", tags: Array(21).fill("t").map((t, i) => t + i) }]) {
      expect(await postDonor(key, body)).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
    }
    expect(await withTenant(o.id, (tx) => tx.select().from(donors))).toHaveLength(0);
  });

  it("20 requests with the same new email at the same moment make one donor", async () => {
    const o = await mkOrg(); const key = (await mkKey(o, ["donors:write"])).key;
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => postDonor(key, { name: `Racer ${i}`, email: "race@example.com", tags: [`t${i}`] })));
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await withTenant(o.id, (tx) => tx.select().from(donors))).toHaveLength(1);
  });

  it("a donor list can be searched and paged", async () => {
    const o = await mkOrg(); const key = (await mkKey(o, ["donors:read"])).key;
    for (let i = 0; i < 7; i++) await mkDonor(o.id, `Person ${String(i).padStart(2, "0")}`);
    await mkDonor(o.id, "50% Off Club");
    const page = await listDonors(key, "?pageSize=3&page=3");
    expect(page.body).toMatchObject({ total: 8, page: 3, pageSize: 3 });
    expect((page.body.donors as object[])).toHaveLength(2);
    expect((await listDonors(key, "?q=50%25")).body.total).toBe(1); // a % in the search is the character, not "anything"
    expect((await listDonors(key, "?page=abc")).status).toBe(400);
  });

  it("the 61st request in a minute is a 429 with Retry-After; another key is not affected; the next minute starts fresh", async () => {
    const o = await mkOrg();
    const a = (await mkKey(o, ["donors:read"], "a")).key; const b = (await mkKey(o, ["donors:read"], "b")).key;
    for (let i = 1; i <= LIMIT_PER_MINUTE; i++) expect((await listDonors(a, "", { now: T0 + i * 100 })).status).toBe(200);
    const blocked = await listDonors(a, "", { now: T0 + 30_000 });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: { code: "rate_limited" } });
    expect(blocked.headers.get("retry-after")).toBe("31"); // the minute began at the first request, 100 ms after T0
    expect((await listDonors(b, "", { now: T0 + 30_000 })).status).toBe(200);
    expect((await listDonors(a, "", { now: T0 + 60_101 })).status).toBe(200);
  });

  it("records the last use at most once a minute", async () => {
    const o = await mkOrg();
    const { key, apiKey } = await mkKey(o, ["donors:read"]);
    const lastUsed = async () => (await withTenant(o.id, (tx) => tx.select().from(apiKeys).where(eq(apiKeys.id, apiKey.id))))[0].lastUsedAt;
    expect(await lastUsed()).toBeNull();
    await listDonors(key);
    const first = await lastUsed();
    expect(first).toBeInstanceOf(Date);
    await listDonors(key);
    await listDonors(key);
    expect((await lastUsed())!.getTime()).toBe(first!.getTime()); // within a minute: unchanged
    await withTenant(o.id, (tx) => tx.update(apiKeys).set({ lastUsedAt: new Date(Date.now() - 2 * 60_000) }).where(eq(apiKeys.id, apiKey.id)));
    await listDonors(key);
    expect((await lastUsed())!.getTime()).toBeGreaterThan(Date.now() - 60_000); // older than a minute: updated
  });
});

describe("AP-01 Free organisations cannot use the API", () => {
  it("a key made on Plus stops working when the organisation goes back to Free, and works again on Plus", async () => {
    const o = await mkOrg("plus");
    const key = (await mkKey(o, ["donors:read", "donors:write"])).key;
    expect((await listDonors(key)).status).toBe(200);
    await changeTier(o.id, o.admin, { tier: "free" });
    const blocked = await listDonors(key);
    expect(blocked).toMatchObject({ status: 403, body: { error: { code: "forbidden", message: "This is a Plus feature" } } });
    expect((await postDonor(key, { name: "Nope" })).status).toBe(403);
    expect(await withTenant(o.id, (tx) => tx.select().from(donors))).toHaveLength(0);
    await changeTier(o.id, o.admin, { tier: "plus" });
    expect((await listDonors(key)).status).toBe(200);
  });

  it("a bad key on a Free organisation is still the plain 401, so the answer never reveals the plan", async () => {
    const free = await mkOrg("free");
    const fake = "syn_live_" + "B".repeat(32);
    expect(await listDonors(fake)).toMatchObject({ status: 401, body: { error: { message: "Invalid or missing API key" } } });
    expect(free.id).toBeTruthy();
  });
});
