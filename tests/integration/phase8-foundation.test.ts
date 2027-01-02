import { afterAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import {
  auditLog, donors, eventRegistrations, events, messageBatches, messageRecipients, messageTemplates, organizations, unsubscribeTokens,
} from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { AUDIT_ACTIONS } from "../../src/server/audit";
import { can } from "../../src/server/permissions";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `p8f${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag} ${++n}`, slug: `${tag}-${n}`, tier: "plus" }).returning();
  orgIds.push(o.id);
  return o.id;
}
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const err = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e as Error & { cause?: { code?: string } }; } };
const ask = async <T,>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];

afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("messaging tables", () => {
  it("are private to the organisation; a recipient is unique per batch and donor", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const { t, batch, donor } = await withTenant(a, async (tx) => {
      const [t] = await tx.insert(messageTemplates).values({ organizationId: a, name: "Thanks", subject: "Hi", body: "Body" }).returning();
      const [d] = await tx.insert(donors).values({ organizationId: a, name: "Dee", email: "dee@x.org", consentEmail: true }).returning();
      const [batch] = await tx.insert(messageBatches).values({ organizationId: a, templateId: t.id, subject: "Hi", body: "Body" }).returning();
      await tx.insert(messageRecipients).values({ organizationId: a, batchId: batch.id, donorId: d.id, address: "dee@x.org" });
      return { t, batch, donor: d };
    });
    expect(batch).toMatchObject({ status: "queued", channel: "email", recipientCount: 0 });
    for (const table of [messageTemplates, messageBatches, messageRecipients]) {
      expect(await withTenant(b, (tx) => tx.select().from(table))).toHaveLength(0);
    }
    expect((await err(withTenant(a, (tx) => tx.insert(messageRecipients).values({ organizationId: a, batchId: batch.id, donorId: donor.id, address: "again@x.org" }))))?.cause?.code).toBe("23505");
    // template names are unique per organisation whatever the letter case, but another organisation may reuse them
    expect((await err(withTenant(a, (tx) => tx.insert(messageTemplates).values({ organizationId: a, name: "THANKS", subject: "s", body: "b" }))))?.cause?.code).toBe("23505");
    await withTenant(b, (tx) => tx.insert(messageTemplates).values({ organizationId: b, name: "Thanks", subject: "s", body: "b" }));
    // B cannot write rows that belong to A
    expect(await err(withTenant(b, (tx) => tx.insert(messageBatches).values({ organizationId: a, subject: "x", body: "y" })))).not.toBeNull();
    void t;
  });
});

describe("unsubscribe functions", () => {
  async function setup(consent = true) {
    const o = await mkOrg();
    const raw = `${tag}-raw-${++n}`;
    const d = await withTenant(o, async (tx) => {
      const [d] = await tx.insert(donors).values({ organizationId: o, name: "Una", email: `una${n}@x.org`, consentEmail: consent }).returning();
      await tx.insert(unsubscribeTokens).values({ organizationId: o, donorId: d.id, tokenHash: hash(raw) });
      return d;
    });
    return { o, raw, d };
  }
  it("lookup tells only the organisation's name and whether the donor is already unsubscribed", async () => {
    const { o, raw } = await setup();
    const [row] = await ask<Record<string, unknown>>(sql`select * from unsubscribe_lookup(${hash(raw)})`);
    expect(Object.keys(row).sort()).toEqual(["already_unsubscribed", "organization_name"]);
    expect(row.already_unsubscribed).toBe(false);
    expect(await ask(sql`select * from unsubscribe_lookup(${hash("wrong")})`)).toHaveLength(0);
    void o;
  });
  it("apply turns consent off once, audits it once, and is safe to repeat", async () => {
    const { o, raw, d } = await setup();
    const first = (await ask<{ organization_id: string; donor_id: string; changed: boolean }>(sql`select * from unsubscribe_apply(${hash(raw)})`))[0];
    expect(first).toMatchObject({ organization_id: o, donor_id: d.id, changed: true });
    const again = (await ask<{ changed: boolean }>(sql`select * from unsubscribe_apply(${hash(raw)})`))[0];
    expect(again.changed).toBe(false);
    const [after] = await withTenant(o, (tx) => tx.select().from(donors).where(eq(donors.id, d.id)));
    expect(after.consentEmail).toBe(false);
    const audit = await withTenant(o, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.organizationId, o), eq(auditLog.action, "donor.unsubscribed"))));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: null, entityType: "donor", entityId: d.id });
    const [tok] = await withTenant(o, (tx) => tx.select().from(unsubscribeTokens).where(eq(unsubscribeTokens.donorId, d.id)));
    expect(tok.usedAt).not.toBeNull();
    expect((await ask<{ already_unsubscribed: boolean }>(sql`select * from unsubscribe_lookup(${hash(raw)})`))[0].already_unsubscribed).toBe(true);
  });
  it("an unknown token changes nothing and returns nothing", async () => {
    const { o, d } = await setup();
    expect(await ask(sql`select * from unsubscribe_apply(${hash("nope")})`)).toHaveLength(0);
    const [after] = await withTenant(o, (tx) => tx.select().from(donors).where(eq(donors.id, d.id)));
    expect(after.consentEmail).toBe(true);
  });
  it("the app role cannot read tokens without an organisation", async () => {
    await setup();
    expect(await db.select().from(unsubscribeTokens)).toHaveLength(0);
  });
});

describe("events tables and lookups", () => {
  it("event_public_by_slug shows only published events, with seats taken; ticket_lookup finds a registration by hash", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    const later = new Date(Date.now() + 86_400_000);
    const mk = (org: string, slug: string, status: "draft" | "published" | "cancelled", capacity: number | null = null) =>
      withTenant(org, async (tx) => (await tx.insert(events).values({ organizationId: org, slug: `${tag}-${slug}`, title: slug, startsAt: later, status, capacity }).returning())[0]);
    const pub = await mk(a, "pub", "published", 10);
    await mk(a, "draft", "draft");
    await mk(a, "cancelled", "cancelled");
    await withTenant(a, async (tx) => {
      await tx.insert(eventRegistrations).values([
        { organizationId: a, eventId: pub.id, name: "Ann", email: "ann@x.org", guests: 2, ticketTokenHash: hash(`${tag}-t1`) },
        { organizationId: a, eventId: pub.id, name: "Bob", email: "bob@x.org", guests: 3, ticketTokenHash: hash(`${tag}-t2`), status: "cancelled" },
      ]);
    });
    const [e] = await ask<{ seats_taken: number; organization_id: string; capacity: number }>(sql`select * from event_public_by_slug(${`${tag}-pub`})`);
    expect(e).toMatchObject({ seats_taken: 2, organization_id: a, capacity: 10 }); // cancelled guests do not hold seats
    for (const s of ["draft", "cancelled", "missing"]) expect(await ask(sql`select * from event_public_by_slug(${`${tag}-${s}`})`)).toHaveLength(0);

    const [t] = await ask<{ name: string; guests: number; event_title: string; organization_id: string }>(sql`select * from ticket_lookup(${hash(`${tag}-t1`)})`);
    expect(t).toMatchObject({ name: "Ann", guests: 2, event_title: "pub", organization_id: a });
    expect(await ask(sql`select * from ticket_lookup(${hash("nope")})`)).toHaveLength(0);

    // privacy and integrity
    expect(await withTenant(b, (tx) => tx.select().from(events))).toHaveLength(0);
    expect(await withTenant(b, (tx) => tx.select().from(eventRegistrations))).toHaveLength(0);
    expect(await db.select().from(events)).toHaveLength(0);
    const dup = withTenant(a, (tx) => tx.insert(eventRegistrations).values({ organizationId: a, eventId: pub.id, name: "Ann2", email: "ANN@x.org", ticketTokenHash: hash("other") }));
    expect((await err(dup))?.cause?.code).toBe("23505"); // same email, live registration
    await withTenant(a, (tx) => tx.insert(eventRegistrations).values({ organizationId: a, eventId: pub.id, name: "Bob again", email: "bob@x.org", ticketTokenHash: hash("bob2") })); // the cancelled one does not block
    expect((await err(withTenant(a, (tx) => tx.insert(eventRegistrations).values({ organizationId: a, eventId: pub.id, name: "Many", email: "many@x.org", guests: 6, ticketTokenHash: hash("m") }))))?.cause?.code).toBe("23514");
    expect((await err(withTenant(a, (tx) => tx.insert(events).values({ organizationId: a, slug: `${tag}-zero`, title: "z", startsAt: later, capacity: 0 }))))?.cause?.code).toBe("23514");
    expect((await err(withTenant(a, (tx) => tx.insert(events).values({ organizationId: a, slug: `${tag}-pub`, title: "dup", startsAt: later }))))?.cause?.code).toBe("23505");
  });
});

describe("permissions and audit names", () => {
  it("message.send and event.manage: admin and fundraiser; event.checkin: admin, fundraiser and finance", () => {
    const roles = ["admin", "finance", "fundraiser", "viewer"];
    expect(roles.map((r) => can(r, "message.send"))).toEqual([true, false, true, false]);
    expect(roles.map((r) => can(r, "event.manage"))).toEqual([true, false, true, false]);
    expect(roles.map((r) => can(r, "event.checkin"))).toEqual([true, true, true, false]);
  });
  it("has the Phase 8 audit names and no duplicates", () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const a of ["message.sent", "message.template_saved", "event.created", "event.published", "event.cancelled", "event.registered", "event.checked_in", "donor.unsubscribed"]) expect(AUDIT_ACTIONS).toContain(a);
  });
});
