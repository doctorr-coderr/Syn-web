// Small builders for the receipt and job tests. Everything is created with a unique tag, and cleaned up with
// purgeOrganisations (the app role cannot delete audit rows).
import { db } from "../../src/server/db/client";
import { donors, gifts, organizations, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import type { EmailMessage, EmailSender } from "../../src/server/adapters/email";
import { AppError } from "../../src/server/http/errors";

export const makeTag = (prefix: string) => `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}`;

export function makeFixtures(tag: string) {
  const orgIds: string[] = [];
  let n = 0;

  async function mkOrg(opts: { details?: boolean } = {}) {
    const withDetails = opts.details ?? true;
    const [o] = await db
      .insert(organizations)
      .values({
        name: `Org ${tag} ${++n}`,
        slug: `${tag}-${n}`,
        legalName: withDetails ? `Helping Hands Foundation ${n}` : null,
        address: withDetails ? "12 Main Street, Springfield" : null,
        taxId: withDetails ? `12-34567${n}` : null,
      })
      .returning();
    orgIds.push(o.id);
    return o;
  }

  async function mkUser(orgId: string, role: "admin" | "finance" | "fundraiser" | "viewer" = "finance") {
    const [u] = await db
      .insert(users)
      .values({ organizationId: orgId, email: `${tag}-${++n}@staff.test`, passwordHash: "x", role })
      .returning();
    return u;
  }

  async function mkDonor(orgId: string, v: { name?: string; email?: string | null } = {}) {
    const email = v.email === undefined ? `${tag}-${++n}@donor.test` : v.email;
    const [d] = await withTenant(orgId, (tx) =>
      tx.insert(donors).values({ organizationId: orgId, name: v.name ?? `Donor ${n}`, email }).returning(),
    );
    return d;
  }

  async function mkGift(orgId: string, v: Partial<typeof gifts.$inferInsert> = {}) {
    const [g] = await withTenant(orgId, (tx) =>
      tx
        .insert(gifts)
        .values({
          organizationId: orgId, amountCents: 5000, source: "offline", status: "succeeded",
          method: "zelle", receivedOn: "2026-03-14", ...v,
        })
        .returning(),
    );
    return g;
  }

  /** An online gift that Stripe confirmed. */
  const mkOnlineGift = (orgId: string, v: Partial<typeof gifts.$inferInsert> = {}) =>
    mkGift(orgId, {
      source: "online", method: null, receivedOn: null, amountCents: 10000, chargeCents: 10000,
      paidAt: new Date("2026-04-02T23:30:00Z"), ...v,
    });

  return { orgIds, mkOrg, mkUser, mkDonor, mkGift, mkOnlineGift };
}

/** Stands in for the real email provider: remembers every message, and can be told to fail. */
export class FakeEmailSender implements EmailSender {
  sent: EmailMessage[] = [];
  /** How many of the next sends should fail. */
  failNext = 0;
  async send(message: EmailMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("Mail server unavailable");
    }
    this.sent.push(message);
  }
  to(address: string) {
    return this.sent.filter((m) => m.to === address);
  }
}

export const errorCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return e instanceof AppError ? e.code : `other: ${(e as Error).name}: ${(e as Error).message}`;
  }
};
export const errorMessage = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return (e as Error).message;
  }
};
