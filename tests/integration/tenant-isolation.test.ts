import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { donors, organizations } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";

let orgA: string;
let orgB: string;
const tag = `t${Date.now()}`;

beforeAll(async () => {
  const [a] = await db.insert(organizations).values({ name: "Test A", slug: `${tag}-a` }).returning();
  const [b] = await db.insert(organizations).values({ name: "Test B", slug: `${tag}-b` }).returning();
  orgA = a.id;
  orgB = b.id;
  await withTenant(orgA, (tx) => tx.insert(donors).values({ organizationId: orgA, name: "Donor of A" }));
  await withTenant(orgB, (tx) => tx.insert(donors).values({ organizationId: orgB, name: "Donor of B" }));
});

afterAll(async () => {
  for (const id of [orgA, orgB]) {
    await withTenant(id, (tx) => tx.delete(donors));
    await db.delete(organizations).where(sql`id = ${id}`);
  }
  await pool.end();
});

describe("tenant isolation (row-level security)", () => {
  it("inside withTenant(A) only A's donors are visible", async () => {
    const rows = await withTenant(orgA, (tx) => tx.select().from(donors));
    expect(rows.map((r) => r.name)).toEqual(["Donor of A"]);
  });

  it("inside withTenant(B) only B's donors are visible", async () => {
    const rows = await withTenant(orgB, (tx) => tx.select().from(donors));
    expect(rows.map((r) => r.name)).toEqual(["Donor of B"]);
  });

  it("outside withTenant nothing is visible", async () => {
    expect(await db.select().from(donors)).toHaveLength(0);
  });

  it("A cannot insert a donor that belongs to B", async () => {
    await expect(
      withTenant(orgA, (tx) => tx.insert(donors).values({ organizationId: orgB, name: "Sneaky" })),
    ).rejects.toThrow();
  });

  it("A cannot update or delete B's donor", async () => {
    const upd = await withTenant(orgA, (tx) =>
      tx.update(donors).set({ name: "Hacked" }).where(sql`organization_id = ${orgB}`).returning(),
    );
    expect(upd).toHaveLength(0);
    const del = await withTenant(orgA, (tx) =>
      tx.delete(donors).where(sql`organization_id = ${orgB}`).returning(),
    );
    expect(del).toHaveLength(0);
  });

  it("the setting does not leak to the next request on the same connection", async () => {
    await withTenant(orgA, (tx) => tx.select().from(donors));
    expect(await db.select().from(donors)).toHaveLength(0);
  });

  it("rejects an orgId that is not a UUID", async () => {
    await expect(withTenant("1; drop table donors", async () => 1)).rejects.toThrow(/UUID/);
  });
});
