import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { auditLog, donors, gifts, messageRecipients, organizations, unsubscribeTokens, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { setEmailSender, type EmailMessage } from "../../src/server/adapters/email";
import { setSmsSender, type SmsMessage } from "../../src/server/adapters/sms";
import { createCampaign, publishCampaign } from "../../src/server/campaigns/campaigns";
import { runDueJobs } from "../../src/server/jobs/worker";
import { listBatches, getBatch, getBatchDetail, previewAudience, processBatch, queueBatch, retryFailed } from "../../src/server/messaging/send";
import { createTemplate, getTemplate, listTemplates, updateTemplate } from "../../src/server/messaging/templates";
import { applyUnsubscribe, getUnsubscribeInfo, hashToken, newToken } from "../../src/server/messaging/unsubscribe";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `msg${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
let sent: EmailMessage[] = [];
let sms: SmsMessage[] = [];
let failFor: string[] = [];

setEmailSender({ send: async (m) => { if (failFor.includes(m.to)) throw new Error(`SMTP refused ${m.to}`); sent.push(m); } });
setSmsSender({ send: async (m) => { sms.push(m); return { status: "simulated" }; } });

async function mkOrg(tier: "free" | "plus" = "plus", extra: Partial<typeof organizations.$inferInsert> = {}) {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag} ${++n}`, slug: `${tag}-${n}`, tier, ...extra }).returning();
  orgIds.push(o.id);
  const [u] = await db.insert(users).values({ organizationId: o.id, email: `${tag}-${n}@x.org`, passwordHash: "x", role: "admin" }).returning();
  return { id: o.id, actor: { userId: u.id } };
}
type D = Partial<typeof donors.$inferInsert> & { name: string };
const mkDonor = async (orgId: string, d: D) =>
  (await withTenant(orgId, (tx) => tx.insert(donors).values({ organizationId: orgId, consentEmail: true, email: `${d.name.toLowerCase().replace(/\W/g, "")}${++n}@x.org`, ...d }).returning()))[0];
const codeOf = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code ?? "other"; } };
const fieldsOf = async (p: Promise<unknown>) => { try { await p; return {}; } catch (e) { return (e as { fields?: Record<string, string> }).fields ?? {}; } };
const msg = { subject: "News", body: "Hi {{first_name}}" };
const recipients = (orgId: string, batchId: string) => withTenant(orgId, (tx) => tx.select().from(messageRecipients).where(eq(messageRecipients.batchId, batchId)));
const addresses = (rows: { address: string }[]) => rows.map((r) => r.address).sort();

beforeEach(() => { sent = []; sms = []; failFor = []; });
afterAll(async () => { setEmailSender(null); setSmsSender(null); await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });
vi.spyOn(console, "log").mockImplementation(() => {});

describe("MS-01 who is chosen", () => {
  it("only donors who agreed and have an address; filters narrow it; the counts say who was left out", async () => {
    const o = await mkOrg();
    const a = await mkDonor(o.id, { name: "Ann", tags: ["vip"] });
    const vip = await mkDonor(o.id, { name: "Vera", tags: ["vip", "local"] });
    const plain = await mkDonor(o.id, { name: "Pat" });
    await mkDonor(o.id, { name: "Noconsent", consentEmail: false });
    await mkDonor(o.id, { name: "Noaddress", email: null });
    const other = await mkOrg();
    await mkDonor(other.id, { name: "Elsewhere" });

    const all = await previewAudience(o.id, {});
    expect(all).toMatchObject({ count: 3, skippedNoConsent: 1, skippedNoContact: 1, tooMany: false });
    expect(all.sample?.firstName).toBeTruthy();
    expect((await previewAudience(o.id, { tag: "VIP" })).count).toBe(2);
    expect((await previewAudience(o.id, { tag: "local" })).count).toBe(1);

    // gifts: only SUCCEEDED gifts count, for the campaign and for the time window
    const c = await createCampaign(o.id, { title: `C ${tag}`, story: "s", suggestedAmountsCents: [1000] });
    await publishCampaign(o.id, c.id);
    const day = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
    await withTenant(o.id, async (tx) => {
      await tx.insert(gifts).values([
        { organizationId: o.id, donorId: a.id, campaignId: c.id, amountCents: 1000, status: "succeeded", source: "offline", method: "cash", receivedOn: day(3) },
        { organizationId: o.id, donorId: vip.id, campaignId: c.id, amountCents: 1000, status: "voided", source: "offline", method: "cash", receivedOn: day(3) },
        { organizationId: o.id, donorId: plain.id, amountCents: 1000, status: "succeeded", source: "offline", method: "cash", receivedOn: day(400) },
        { organizationId: o.id, donorId: vip.id, amountCents: 1000, status: "pending", source: "online" },
      ]);
    });
    expect((await previewAudience(o.id, { campaignId: c.id })).count).toBe(1); // Ann only: Vera's gift is voided
    expect((await previewAudience(o.id, { givenInLastDays: 30 })).count).toBe(1); // Ann: Pat's is old, Vera's is not succeeded
    expect((await previewAudience(o.id, { givenInLastDays: 500 })).count).toBe(2);
    expect(await codeOf(previewAudience(o.id, { campaignId: "00000000-0000-4000-8000-000000000000" }))).toBe("invalid");
    expect(await codeOf(previewAudience(o.id, { givenInLastDays: 0 }))).toBe("invalid");

    const b = await queueBatch(o.id, o.actor, { ...msg, audience: { tag: "vip" } });
    expect(b).toMatchObject({ status: "queued", recipientCount: 2 });
    expect(addresses(await recipients(o.id, b.id))).toEqual([a.email!, vip.email!].sort());
  });

  it("an SMS audience needs SMS consent and a number", async () => {
    const o = await mkOrg();
    await mkDonor(o.id, { name: "Tex", consentSms: true, phone: "+1555000111" });
    await mkDonor(o.id, { name: "NoNumber", consentSms: true, phone: null });
    await mkDonor(o.id, { name: "EmailOnly" });
    expect(await previewAudience(o.id, {}, "sms")).toMatchObject({ count: 1, skippedNoContact: 1, skippedNoConsent: 1 });
    const b = await queueBatch(o.id, o.actor, { channel: "sms", body: "Gala on Friday, {{first_name}}!", audience: {} });
    await processBatch(o.id, b.id);
    expect(sms).toEqual([{ to: "+1555000111", text: "Gala on Friday, Tex! Reply STOP to opt out." }]);
    expect(sent).toHaveLength(0);
    expect(await getBatch(o.id, b.id)).toMatchObject({ status: "done", sentCount: 1 });
    expect((await recipients(o.id, b.id))[0].status).toBe("simulated");
  });

  it("refuses an empty audience, bad input, and more than 5 messages an hour", async () => {
    const o = await mkOrg();
    expect(await codeOf(queueBatch(o.id, o.actor, { ...msg, audience: {} }))).toBe("invalid"); // nobody yet
    await mkDonor(o.id, { name: "Only" });
    expect(await fieldsOf(queueBatch(o.id, o.actor, { subject: "", body: "x" }))).toHaveProperty("subject");
    expect(await fieldsOf(queueBatch(o.id, o.actor, { subject: "s", body: "" }))).toHaveProperty("body");
    expect(await fieldsOf(queueBatch(o.id, o.actor, { channel: "sms", body: "x".repeat(321) }))).toHaveProperty("body");
    expect(await fieldsOf(queueBatch(o.id, o.actor, { ...msg, channel: "pigeon" }))).toHaveProperty("channel");
    for (let i = 0; i < 5; i++) await queueBatch(o.id, o.actor, msg);
    expect(await codeOf(queueBatch(o.id, o.actor, msg))).toBe("conflict");
    expect((await listBatches(o.id)).length).toBe(5);
  });
});

describe("MS-02 consent is checked again when sending", () => {
  it("a donor who unsubscribes after queueing is skipped, everyone else still gets it", async () => {
    const o = await mkOrg();
    const stay = await mkDonor(o.id, { name: "Stay" });
    const leave = await mkDonor(o.id, { name: "Leave" });
    const b = await queueBatch(o.id, o.actor, msg);
    expect(b.recipientCount).toBe(2);
    const raw = newToken();
    await withTenant(o.id, (tx) => tx.insert(unsubscribeTokens).values({ organizationId: o.id, donorId: leave.id, tokenHash: hashToken(raw) }));
    expect(await applyUnsubscribe(raw)).toEqual({ changed: true });
    const r = await processBatch(o.id, b.id);
    expect(r).toEqual({ sent: 1, failed: 0, skipped: 1 });
    expect(sent.map((m) => m.to)).toEqual([stay.email]);
    const detail = await getBatchDetail(o.id, b.id);
    expect(detail.problems).toEqual([expect.objectContaining({ donorId: leave.id, status: "skipped" })]);
    expect(detail.batch).toMatchObject({ status: "done", sentCount: 1, skippedCount: 1 });
  });
});

describe("MS-03 sending happens once", () => {
  it("running the worker and the batch again sends nothing more", async () => {
    const o = await mkOrg();
    await mkDonor(o.id, { name: "One" });
    await mkDonor(o.id, { name: "Two" });
    const b = await queueBatch(o.id, o.actor, msg);
    expect(sent).toHaveLength(0); // queueing never sends
    const run = await runDueJobs({ onlyOrganizations: [o.id] });
    expect(run).toMatchObject({ claimed: 1, done: 1 });
    expect(sent).toHaveLength(2);
    expect((await runDueJobs({ onlyOrganizations: [o.id] })).claimed).toBe(0);
    await processBatch(o.id, b.id);
    expect(sent).toHaveLength(2);
    expect(await getBatch(o.id, b.id)).toMatchObject({ status: "done", sentCount: 2, failedCount: 0 });
  });

  it("a failing address is marked failed with a short reason; a retry sends only to it", async () => {
    const o = await mkOrg();
    const ok = await mkDonor(o.id, { name: "Fine" });
    const bad = await mkDonor(o.id, { name: "Broken" });
    const b = await queueBatch(o.id, o.actor, msg);
    failFor = [bad.email!];
    await processBatch(o.id, b.id);
    expect(sent.map((m) => m.to)).toEqual([ok.email]);
    const d = await getBatchDetail(o.id, b.id);
    expect(d.batch).toMatchObject({ sentCount: 1, failedCount: 1 });
    expect(d.problems[0]).toMatchObject({ status: "failed", detail: `SMTP refused ${bad.email}` });
    failFor = [];
    await retryFailed(o.id, o.actor, b.id);
    await runDueJobs({ onlyOrganizations: [o.id] });
    expect(sent.map((m) => m.to)).toEqual([ok.email, bad.email]);
    expect(await getBatch(o.id, b.id)).toMatchObject({ status: "done", sentCount: 2, failedCount: 0 });
    expect(await codeOf(retryFailed(o.id, o.actor, b.id))).toBe("conflict"); // nothing left to retry
  });

  it("audits the send with who did it", async () => {
    const o = await mkOrg();
    await mkDonor(o.id, { name: "Audited" });
    const b = await queueBatch(o.id, o.actor, msg);
    const rows = await withTenant(o.id, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.organizationId, o.id), eq(auditLog.action, "message.sent"))));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorUserId: o.actor.userId, entityType: "message_batch", entityId: b.id });
    expect(JSON.stringify(rows[0].after)).not.toContain("@"); // no addresses in the audit trail
  });
});

describe("MS-04 the text that goes out", () => {
  it("fills placeholders, adds the footer and a working unsubscribe link, and sets List-Unsubscribe", async () => {
    const o = await mkOrg("plus", { legalName: "Hope Fund Inc", address: "12 Main St, Chicago" });
    const d = await mkDonor(o.id, { name: "Dee Donor" });
    const c = await createCampaign(o.id, { title: "Clean water", story: "s", suggestedAmountsCents: [1000] });
    const b = await queueBatch(o.id, o.actor, { subject: "{{organisation}}: {{campaign_title}}", body: "Hi {{first_name}},\nThanks from {{organisation}}.", audience: { campaignId: c.id } }).catch(() => null);
    expect(b).toBeNull(); // nobody gave to this campaign yet
    await withTenant(o.id, (tx) => tx.insert(gifts).values({ organizationId: o.id, donorId: d.id, campaignId: c.id, amountCents: 1000, status: "succeeded", source: "offline", method: "cash", receivedOn: new Date().toISOString().slice(0, 10) }));
    const batch = await queueBatch(o.id, o.actor, { subject: "{{organisation}}: {{campaign_title}}", body: "Hi {{first_name}},\nThanks from {{organisation}}.", audience: { campaignId: c.id } });
    await processBatch(o.id, batch.id);
    const [m] = sent;
    expect(m.subject).toBe("Hope Fund Inc: Clean water");
    expect(m.text).toContain("Hi Dee,\nThanks from Hope Fund Inc.");
    expect(m.text).toContain("Hope Fund Inc\n12 Main St, Chicago");
    const link = /Unsubscribe: (\S+)/.exec(m.text)![1];
    expect(link).toMatch(/\/unsubscribe\/[A-Za-z0-9_-]{43}$/);
    expect(m.headers).toMatchObject({ "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    // the link really unsubscribes, once
    const token = link.split("/").pop()!;
    expect(await getUnsubscribeInfo(token)).toEqual({ organizationName: expect.stringContaining("Org"), alreadyUnsubscribed: false });
    expect(await applyUnsubscribe(token)).toEqual({ changed: true });
    expect(await applyUnsubscribe(token)).toEqual({ changed: false });
    expect((await getUnsubscribeInfo(token))?.alreadyUnsubscribed).toBe(true);
    const [after] = await withTenant(o.id, (tx) => tx.select().from(donors).where(eq(donors.id, d.id)));
    expect(after.consentEmail).toBe(false);
    // the raw token is not stored anywhere
    const stored = await withTenant(o.id, (tx) => tx.select().from(unsubscribeTokens));
    expect(stored.some((t) => t.tokenHash === token)).toBe(false);
    expect(stored.some((t) => t.tokenHash === hashToken(token))).toBe(true);
  });

  it("refuses unknown placeholders when saving a template and when sending", async () => {
    const o = await mkOrg();
    await mkDonor(o.id, { name: "Anyone" });
    expect(await fieldsOf(createTemplate(o.id, o.actor, { name: "T", subject: "Hi {{nickname}}", body: "ok" }))).toHaveProperty("subject");
    expect(await fieldsOf(createTemplate(o.id, o.actor, { name: "T", subject: "ok", body: "Hi {first_name}" }))).toHaveProperty("body");
    expect(await fieldsOf(queueBatch(o.id, o.actor, { subject: "ok", body: "Amount {{amount}}" }))).toHaveProperty("body");
    expect(await listBatches(o.id)).toHaveLength(0);
  });

  it("templates: unique names per organisation, edit, and a batch keeps its own copy of the text", async () => {
    const o = await mkOrg();
    await mkDonor(o.id, { name: "Keeper" });
    const t = await createTemplate(o.id, o.actor, { name: "Thanks", subject: "Thanks", body: "Thank you, {{first_name}}" });
    expect(await codeOf(createTemplate(o.id, o.actor, { name: "THANKS", subject: "s", body: "b" }))).toBe("conflict");
    const b = await queueBatch(o.id, o.actor, { templateId: t.id, subject: t.subject, body: t.body });
    await updateTemplate(o.id, o.actor, t.id, { name: "Thanks", subject: "Changed", body: "Changed" });
    expect((await getBatch(o.id, b.id)).body).toBe("Thank you, {{first_name}}");
    expect((await getTemplate(o.id, t.id)).subject).toBe("Changed");
  });
});

describe("MS-05 organisations and plans", () => {
  it("another organisation's donors, templates and messages are unreachable", async () => {
    const a = await mkOrg();
    const b = await mkOrg();
    await mkDonor(a.id, { name: "Hers" });
    const t = await createTemplate(a.id, a.actor, { name: "Mine", subject: "s", body: "b" });
    const batch = await queueBatch(a.id, a.actor, msg);
    expect(await codeOf(getBatch(b.id, batch.id))).toBe("not_found");
    expect(await codeOf(getTemplate(b.id, t.id))).toBe("not_found");
    expect(await codeOf(retryFailed(b.id, b.actor, batch.id))).toBe("not_found");
    expect(await listBatches(b.id)).toHaveLength(0);
    expect(await listTemplates(b.id)).toHaveLength(0);
    expect(await codeOf(queueBatch(b.id, b.actor, msg))).toBe("invalid"); // B has no donors: A's are not visible
    // a template id from another organisation is simply not linked
    await mkDonor(b.id, { name: "His" });
    const mine = await queueBatch(b.id, b.actor, { ...msg, templateId: t.id });
    expect(mine.templateId).toBeNull();
  });

  it("a Free organisation cannot send, retry or save templates, but can still read its history", async () => {
    const o = await mkOrg("plus");
    await mkDonor(o.id, { name: "Was plus" });
    const batch = await queueBatch(o.id, o.actor, msg);
    await db.update(organizations).set({ tier: "free" }).where(eq(organizations.id, o.id));
    expect(await codeOf(queueBatch(o.id, o.actor, msg))).toBe("forbidden");
    expect(await codeOf(retryFailed(o.id, o.actor, batch.id))).toBe("forbidden");
    expect(await codeOf(createTemplate(o.id, o.actor, { name: "T", subject: "s", body: "b" }))).toBe("forbidden");
    expect(await listBatches(o.id)).toHaveLength(1);
    expect((await getBatch(o.id, batch.id)).id).toBe(batch.id);
  });
});

describe("MS-06 unsubscribe tokens", () => {
  it("a wrong-shaped, unknown or reused-elsewhere token changes nothing and leaks nothing", async () => {
    const o = await mkOrg();
    const d = await mkDonor(o.id, { name: "Safe" });
    for (const bad of ["", "abc", "x".repeat(42), "x".repeat(44), "../../etc/passwd", `${"a".repeat(42)}!`, newToken()]) {
      expect(await applyUnsubscribe(bad)).toBeNull();
      expect(await getUnsubscribeInfo(bad)).toBeNull();
    }
    // the hash is not a token: presenting the stored hash does not work
    const raw = newToken();
    await withTenant(o.id, (tx) => tx.insert(unsubscribeTokens).values({ organizationId: o.id, donorId: d.id, tokenHash: hashToken(raw) }));
    expect(await applyUnsubscribe(hashToken(raw).slice(0, 43))).toBeNull();
    const [after] = await withTenant(o.id, (tx) => tx.select().from(donors).where(eq(donors.id, d.id)));
    expect(after.consentEmail).toBe(true);
    expect(await getUnsubscribeInfo(raw)).toMatchObject({ alreadyUnsubscribed: false });
  });
});
