import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { gifts, organizations, stripeEvents } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";

const tag = `gft${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}` }).returning();
  orgIds.push(o.id);
  return o.id;
}
const online = (orgId: string, over: Partial<typeof gifts.$inferInsert> = {}) =>
  ({ organizationId: orgId, amountCents: 10000, source: "online", ...over }) as typeof gifts.$inferInsert;

afterAll(async () => {
  for (const id of orgIds) await withTenant(id, (tx) => tx.delete(gifts).where(eq(gifts.organizationId, id)));
  if (orgIds.length) await db.delete(organizations).where(inArray(organizations.id, orgIds));
  await db.delete(stripeEvents).where(sql`event_id like ${tag + "%"}`);
  await pool.end();
});

describe("gifts table", () => {
  it("row-level security: org B cannot see, change or insert into org A's gifts", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const [g] = await withTenant(a, (tx) => tx.insert(gifts).values(online(a)).returning());
    expect(await withTenant(b, (tx) => tx.select().from(gifts))).toEqual([]);
    const upd = await withTenant(b, (tx) => tx.update(gifts).set({ status: "refunded" }).where(eq(gifts.id, g.id)).returning());
    expect(upd).toEqual([]);
    await expect(withTenant(b, (tx) => tx.insert(gifts).values(online(a)))).rejects.toThrow();
    expect((await withTenant(a, (tx) => tx.select().from(gifts).where(eq(gifts.id, g.id))))[0].status).toBe("pending");
  });

  it("with no organisation set, nothing is visible", async () => {
    const a = await mkOrg();
    await withTenant(a, (tx) => tx.insert(gifts).values(online(a)));
    expect(await db.select().from(gifts).where(eq(gifts.organizationId, a))).toEqual([]);
  });

  it("refuses zero or negative amounts and negative fees", async () => {
    const a = await mkOrg();
    await expect(withTenant(a, (tx) => tx.insert(gifts).values(online(a, { amountCents: 0 })))).rejects.toThrow();
    await expect(withTenant(a, (tx) => tx.insert(gifts).values(online(a, { amountCents: -5 })))).rejects.toThrow();
    await expect(withTenant(a, (tx) => tx.insert(gifts).values(online(a, { feePlatformCents: -1 })))).rejects.toThrow();
  });

  it("a Stripe session or payment intent can belong to only one gift", async () => {
    const a = await mkOrg();
    await withTenant(a, (tx) => tx.insert(gifts).values(online(a, { stripeCheckoutSession: `${tag}_cs`, stripePaymentIntent: `${tag}_pi` })));
    await expect(withTenant(a, (tx) => tx.insert(gifts).values(online(a, { stripeCheckoutSession: `${tag}_cs` })))).rejects.toThrow();
    await expect(withTenant(a, (tx) => tx.insert(gifts).values(online(a, { stripePaymentIntent: `${tag}_pi` })))).rejects.toThrow();
    // gifts without Stripe ids (offline) are unlimited
    await withTenant(a, (tx) => tx.insert(gifts).values([online(a, { source: "offline", method: "cash" }), online(a, { source: "offline", method: "cash" })]));
  });
});

describe("public_gift_status()", () => {
  it("answers the status of one gift, for any organisation, and null for an unknown id", async () => {
    const a = await mkOrg();
    const [g] = await withTenant(a, (tx) => tx.insert(gifts).values(online(a, { status: "succeeded" })).returning());
    const ask = async (id: string) =>
      (await db.execute<{ s: string | null }>(sql`select public_gift_status(${id}::uuid) as s`)).rows[0].s;
    expect(await ask(g.id)).toBe("succeeded");
    expect(await ask("00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("does not open the table: a plain select outside a tenant still sees nothing", async () => {
    const a = await mkOrg();
    const [g] = await withTenant(a, (tx) => tx.insert(gifts).values(online(a)).returning());
    expect(await db.select().from(gifts).where(eq(gifts.id, g.id))).toEqual([]);
  });
});

describe("stripe_events", () => {
  it("the same event id can be stored only once", async () => {
    const id = `${tag}_evt1`;
    await db.insert(stripeEvents).values({ eventId: id, type: "checkout.session.completed" });
    const again = await db.insert(stripeEvents).values({ eventId: id, type: "x" }).onConflictDoNothing().returning();
    expect(again).toEqual([]);
  });
});
