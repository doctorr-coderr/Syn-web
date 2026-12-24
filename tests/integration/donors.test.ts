import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { donors, organizations } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { assertCan } from "../../src/server/permissions";
import { AppError } from "../../src/server/http/errors";
import {
  createDonor, findOrCreateDonorByEmail, getDonor, listDonors, listTags, setTags, updateDonor,
} from "../../src/server/crm/donors";

const tag = `don${Date.now()}`;
const orgIds: string[] = [];
let n = 0;

async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}` }).returning();
  orgIds.push(o.id);
  return o.id;
}
const code = async (p: Promise<unknown>) => {
  try { await p; return "no error"; } catch (e) { return e instanceof AppError ? e.code : `other: ${String(e)}`; }
};

afterAll(async () => {
  for (const id of orgIds) await withTenant(id, (tx) => tx.delete(donors).where(eq(donors.organizationId, id)));
  if (orgIds.length) await db.delete(organizations).where(inArray(organizations.id, orgIds));
  await pool.end();
});

describe("tenant isolation for donors", () => {
  it("A never sees B's donors in lists, search or by id (404, never 403)", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const da = await createDonor(a, { name: "Ada Adams", email: "ada@x.org" });
    const db_ = await createDonor(b, { name: "Ada Brown", email: "ada.b@x.org" });
    expect((await listDonors(a)).donors.map((d) => d.id)).toEqual([da.id]);
    expect((await listDonors(a, { q: "ada" })).donors.map((d) => d.id)).toEqual([da.id]);
    expect(await code(getDonor(a, db_.id))).toBe("not_found");
    expect(await code(updateDonor(a, db_.id, { name: "Hacked" }))).toBe("not_found");
    expect((await getDonor(b, db_.id)).name).toBe("Ada Brown"); // untouched
  });

  it("the same email can exist in two organisations, but only once inside one", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    await createDonor(a, { name: "One", email: "same@x.org" });
    await createDonor(b, { name: "Two", email: "same@x.org" });
    expect(await code(createDonor(a, { name: "Dup", email: "SAME@x.org" }))).toBe("conflict");
  });
});

describe("donor rules", () => {
  it("normalises email to lower case, empty email to null, and cleans tags", async () => {
    const a = await mkOrg();
    const d = await createDonor(a, { name: "  Bea  ", email: " Bea@Example.ORG ", tags: [" Major ", "major", "Board"] });
    expect(d.name).toBe("Bea");
    expect(d.email).toBe("bea@example.org");
    expect(d.tags).toEqual(["major", "board"]);
    const noEmail = await createDonor(a, { name: "No Mail", email: "" });
    expect(noEmail.email).toBeNull();
    // several donors without an email are allowed
    await createDonor(a, { name: "No Mail 2" });
  });

  it("rejects a bad email and a missing name as 'invalid'", async () => {
    const a = await mkOrg();
    // input rules throw a ZodError; the route handler turns it into a 400 "invalid" answer
    await expect(createDonor(a, { name: "X", email: "not-an-email" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(createDonor(a, { name: "  " })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("update changes only the fields sent; changing email to another donor's email conflicts", async () => {
    const a = await mkOrg();
    const d1 = await createDonor(a, { name: "D1", email: "d1@x.org", consentEmail: true });
    const d2 = await createDonor(a, { name: "D2", email: "d2@x.org" });
    const u = await updateDonor(a, d1.id, { phone: "555-0100" });
    expect(u.phone).toBe("555-0100");
    expect(u.consentEmail).toBe(true);
    expect(u.email).toBe("d1@x.org");
    expect(await code(updateDonor(a, d2.id, { email: "D1@x.org" }))).toBe("conflict");
    expect((await getDonor(a, d2.id)).email).toBe("d2@x.org");
    // consent can be switched off again
    expect((await updateDonor(a, d1.id, { consentEmail: false })).consentEmail).toBe(false);
  });

  it("setTags replaces the list; the tag filter and listTags work", async () => {
    const a = await mkOrg();
    const d1 = await createDonor(a, { name: "T1", tags: ["board"] });
    const d2 = await createDonor(a, { name: "T2", tags: ["major", "board"] });
    await setTags(a, d1.id, ["volunteer"]);
    expect((await getDonor(a, d1.id)).tags).toEqual(["volunteer"]);
    expect((await listDonors(a, { tag: "board" })).donors.map((d) => d.id)).toEqual([d2.id]);
    expect(await listTags(a)).toEqual(["board", "major", "volunteer"]);
  });
});

describe("list and search", () => {
  it("searches name and email, treats % and _ as plain characters, sorts by name and pages", async () => {
    const a = await mkOrg();
    for (const name of ["Zed", "alice", "Bob"]) await createDonor(a, { name, email: `${name.toLowerCase()}@x.org` });
    await createDonor(a, { name: "Fifty 50%", email: "pct@x.org" });
    expect((await listDonors(a)).donors.map((d) => d.name)).toEqual(["alice", "Bob", "Fifty 50%", "Zed"]);
    expect((await listDonors(a, { q: "BOB@" })).donors.map((d) => d.name)).toEqual(["Bob"]);
    expect((await listDonors(a, { q: "%" })).donors.map((d) => d.name)).toEqual(["Fifty 50%"]);
    expect((await listDonors(a, { q: "_" })).total).toBe(0);
    const p1 = await listDonors(a, { pageSize: 3, page: 1 });
    const p2 = await listDonors(a, { pageSize: 3, page: 2 });
    expect(p1.total).toBe(4);
    expect(p1.donors).toHaveLength(3);
    expect(p2.donors.map((d) => d.name)).toEqual(["Zed"]);
  });

  it("a nonsense page size is rejected", async () => {
    const a = await mkOrg();
    await expect(listDonors(a, { pageSize: 5000 })).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("findOrCreateDonorByEmail", () => {
  it("finds an existing donor without changing it, ignoring letter case", async () => {
    const a = await mkOrg();
    const d = await createDonor(a, { name: "Original", email: "o@x.org", tags: ["vip"] });
    const r = await findOrCreateDonorByEmail(a, { name: "Someone Else", email: "O@X.org" });
    expect(r.created).toBe(false);
    expect(r.donor.id).toBe(d.id);
    expect(r.donor.name).toBe("Original");
    expect(r.donor.tags).toEqual(["vip"]);
  });

  it("20 simultaneous calls for one new email make exactly one donor", async () => {
    const a = await mkOrg();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => findOrCreateDonorByEmail(a, { name: "Racer", email: "race@x.org" })),
    );
    expect(new Set(results.map((r) => r.donor.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect((await listDonors(a)).total).toBe(1);
  });

  it("does not match across organisations", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const da = await createDonor(a, { name: "A side", email: "x@x.org" });
    const r = await findOrCreateDonorByEmail(b, { name: "B side", email: "x@x.org" });
    expect(r.created).toBe(true);
    expect(r.donor.id).not.toBe(da.id);
  });
});

describe("permissions", () => {
  it("viewer can view but not edit; finance can view/export but not edit; fundraiser edits", () => {
    const as = (role: string) => ({ role, status: "active" });
    expect(() => assertCan(as("viewer"), "donor.view")).not.toThrow();
    expect(() => assertCan(as("viewer"), "donor.edit")).toThrow();
    expect(() => assertCan(as("finance"), "donor.edit")).toThrow();
    expect(() => assertCan(as("fundraiser"), "donor.edit")).not.toThrow();
    expect(() => assertCan(as("admin"), "donor.edit")).not.toThrow();
  });
});
