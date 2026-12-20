import { pool, db } from "./client";
import { organizations, donors } from "./schema";
import { withTenant } from "./tenant";

// Fake data only. Safe to run again: existing organisations are reused.
const ORGS = [
  { name: "Hope Water Initiative", slug: "hope-water", donors: ["Abel Tesfaye", "Marta Kebede", "Samuel Alem"] },
  { name: "Green Roots Foundation", slug: "green-roots", donors: ["Lia Bekele", "Daniel Girma", "Sara Tadesse"] },
];

async function main() {
  for (const o of ORGS) {
    const [org] = await db
      .insert(organizations)
      .values({ name: o.name, slug: o.slug })
      .onConflictDoUpdate({ target: organizations.slug, set: { name: o.name } })
      .returning();
    await withTenant(org.id, async (tx) => {
      const existing = await tx.select({ id: donors.id }).from(donors);
      if (existing.length > 0) return;
      await tx.insert(donors).values(
        o.donors.map((name, i) => ({
          organizationId: org.id,
          name,
          email: `${name.split(" ")[0].toLowerCase()}@example.com`,
          tags: i === 0 ? ["major-donor"] : [],
          consentEmail: i !== 2,
        })),
      );
    });
    console.log(`seeded ${o.name}`);
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => pool.end());
