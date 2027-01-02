// Custom domain for the public pages (Plus). One domain per organisation. The admin adds it, publishes a TXT record
// to prove ownership, and Syn verifies it. Only a VERIFIED domain is ever served (see routing.ts).
// TLS certificates and pointing the name at Syn are the hosting platform's job, not this code's.
import { randomBytes } from "node:crypto";
import dns from "node:dns/promises";
import { eq } from "drizzle-orm";
import { writeAudit } from "../audit";
import { customDomains } from "../db/schema";
import { withTenant } from "../db/tenant";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";
import { requireFeature } from "../tiers/features";
import { normaliseHostname, verificationRecordName } from "./hostname";

export type DomainView = {
  hostname: string; verified: boolean; verifiedAt: Date | null;
  recordName: string; recordValue: string;
};

export type TxtLookup = (name: string) => Promise<string[]>;
const defaultLookup: TxtLookup = async (name) => {
  try { return (await dns.resolveTxt(name)).map((parts) => parts.join("")); }
  catch { return []; } // no such record yet
};

type Row = typeof customDomains.$inferSelect;
const view = (r: Row): DomainView => ({
  hostname: r.hostname, verified: r.verifiedAt !== null, verifiedAt: r.verifiedAt,
  recordName: verificationRecordName(r.hostname), recordValue: r.verificationToken,
});

function isUniqueViolation(e: unknown): boolean {
  const code = (x: unknown) => (x && typeof x === "object" ? (x as { code?: unknown }).code : undefined);
  return code(e) === "23505" || code((e as { cause?: unknown } | null)?.cause) === "23505";
}

export async function getDomain(orgId: string): Promise<DomainView | null> {
  const [r] = await withTenant(orgId, (tx) => tx.select().from(customDomains).where(eq(customDomains.organizationId, orgId)).limit(1));
  return r ? view(r) : null;
}

export async function addDomain(orgId: string, actor: { userId: string }, rawHostname: unknown): Promise<DomainView> {
  await requireFeature(orgId, "custom_domain");
  const hostname = normaliseHostname(rawHostname);
  try {
    return await withTenant(orgId, async (tx) => {
      const [existing] = await tx.select({ id: customDomains.id }).from(customDomains).where(eq(customDomains.organizationId, orgId)).limit(1);
      if (existing) throw new ConflictError("Remove the current domain before adding another one");
      const [row] = await tx.insert(customDomains).values({ organizationId: orgId, hostname, verificationToken: randomBytes(16).toString("hex") }).returning();
      await writeAudit(tx, { organizationId: orgId, actorUserId: actor.userId, action: "domain.added", entityType: "domain", entityId: row.id, after: { hostname } });
      return view(row);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("That domain is already in use");
    throw e;
  }
}

export async function verifyDomain(orgId: string, actor: { userId: string }, lookup: TxtLookup = defaultLookup): Promise<DomainView> {
  await requireFeature(orgId, "custom_domain");
  const current = await getDomain(orgId);
  if (!current) throw new NotFoundError("No domain to verify");
  if (current.verified) return current;
  const records = await lookup(current.recordName); // network call, no transaction open
  if (!records.some((r) => r.trim() === current.recordValue)) {
    throw new InvalidError("We could not find the record yet. DNS changes can take a while; try again in a few minutes.", { hostname: "Record not found yet" });
  }
  return withTenant(orgId, async (tx) => {
    const [row] = await tx.update(customDomains).set({ verifiedAt: new Date() }).where(eq(customDomains.organizationId, orgId)).returning();
    if (!row) throw new NotFoundError("No domain to verify");
    await writeAudit(tx, { organizationId: orgId, actorUserId: actor.userId, action: "domain.verified", entityType: "domain", entityId: row.id, after: { hostname: row.hostname } });
    return view(row);
  });
}

/** Allowed on every plan: an organisation that drops to Free can still take its domain off. */
export async function removeDomain(orgId: string, actor: { userId: string }): Promise<void> {
  await withTenant(orgId, async (tx) => {
    const [row] = await tx.delete(customDomains).where(eq(customDomains.organizationId, orgId)).returning();
    if (!row) throw new NotFoundError("No domain to remove");
    await writeAudit(tx, { organizationId: orgId, actorUserId: actor.userId, action: "domain.removed", entityType: "domain", entityId: row.id, before: { hostname: row.hostname } });
  });
}
