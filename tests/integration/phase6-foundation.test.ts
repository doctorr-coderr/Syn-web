import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { donors, imports, organizations } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { can } from "../../src/server/permissions";
import { centsToDollars, csvCell, toCsv } from "../../src/server/csv/format";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `p6f${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}` }).returning();
  orgIds.push(o.id);
  return o.id;
}

afterAll(async () => {
  await purgeOrganisations(orgIds);
  await closeOwnerPool();
  await pool.end();
});

describe("imports table", () => {
  it("is private to its organisation and links donors made by an import", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const imp = await withTenant(a, async (tx) => {
      const [i] = await tx.insert(imports).values({ organizationId: a, kind: "donors", filename: "x.csv" }).returning();
      await tx.insert(donors).values({ organizationId: a, name: "Imported", importId: i.id });
      return i;
    });
    expect(imp.status).toBe("previewed");
    expect(await withTenant(b, (tx) => tx.select().from(imports))).toHaveLength(0);
    expect(await withTenant(a, (tx) => tx.select().from(imports).where(eq(imports.id, imp.id)))).toHaveLength(1);
    // An organisation cannot write a row for another organisation.
    await expect(withTenant(b, (tx) => tx.insert(imports).values({ organizationId: a, kind: "gifts", filename: "y.csv" }))).rejects.toThrow();
  });
});

describe("permissions", () => {
  it("only admin and finance may import; everyone with report.view may see reports", () => {
    expect(can("admin", "import.run")).toBe(true);
    expect(can("finance", "import.run")).toBe(true);
    expect(can("fundraiser", "import.run")).toBe(false);
    expect(can("viewer", "import.run")).toBe(false);
    for (const r of ["admin", "finance", "fundraiser", "viewer"]) expect(can(r, "report.view")).toBe(true);
  });
});

describe("csv writer", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(12.5)).toBe("12.5");
  });
  it("defuses spreadsheet formulas in text but leaves numbers alone", () => {
    for (const bad of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", '=HYPERLINK("http://evil")']) expect(csvCell(bad).replace(/^"/, "").startsWith("'")).toBe(true);
    expect(csvCell(-5)).toBe("-5");
  });
  it("writes a header, CRLF lines and a BOM", () => {
    expect(toCsv(["a", "b"], [[1, "x"]])).toBe("\uFEFFa,b\r\n1,x\r\n");
  });
  it("formats cents as dollars", () => {
    expect([0, 5, 100, 12345, -250].map(centsToDollars)).toEqual(["0.00", "0.05", "1.00", "123.45", "-2.50"]);
  });
});
