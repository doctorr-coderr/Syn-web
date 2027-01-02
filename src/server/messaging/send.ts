// Sending messages (Phase 8 Track A).
//
// queueBatch does NOT send. It fixes who gets the message (one recipient row per person), copies the text, audits it and
// queues a background job, all in one transaction. The worker (jobs.ts -> processBatch) then sends one recipient at a
// time. Two protections make a double send impossible in normal running:
//   * a recipient is only sent while its status is "pending", and is marked right after the send;
//   * consent is checked AGAIN for each person at the moment of sending, so an unsubscribe that arrives between
//     "queued" and "sent" is honoured.
// Delivery is "at least once" like every job: a crash between the send and the marking could repeat ONE email.
import { and, asc, count, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { sendEmail } from "../adapters/email";
import { sendSms } from "../adapters/sms";
import { writeAudit } from "../audit";
import { campaigns, donors, messageBatches, messageRecipients, organizations, unsubscribeTokens } from "../db/schema";
import { withTenant } from "../db/tenant";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";
import { enqueueJob } from "../jobs/queue";
import { requireFeature } from "../tiers/features";
import { MAX_RECIPIENTS, parseAudience, resolveAudience, resolveAudienceTx, type Audience, type Channel } from "./audience";
import { firstNameOf, fillTemplate, LIMITS, unknownPlaceholders, type TemplateValues } from "./template";
import { hashToken, newToken, unsubscribeUrl } from "./unsubscribe";

export const MAX_BATCHES_PER_HOUR = 5;
export type MessageBatch = typeof messageBatches.$inferSelect;

const inputSchema = z.object({
  channel: z.enum(["email", "sms"], { error: "Choose email or SMS" }).default("email"),
  templateId: z.uuid().optional(),
  subject: z.string().trim().max(LIMITS.subjectMax, { error: "The subject is too long" }).default(""),
  body: z.string({ error: "Write the message" }).trim().min(1, { error: "Write the message" }),
  audience: z.unknown().optional(),
});

function parseInput(raw: unknown) {
  const r = inputSchema.safeParse(raw);
  const fields: Record<string, string> = {};
  if (!r.success) for (const i of r.error.issues) fields[String(i.path[0] ?? "form")] ??= i.message;
  const d = r.success ? r.data : null;
  if (d) {
    if (d.channel === "email" && !d.subject) fields.subject = "Write a subject";
    const max = d.channel === "sms" ? LIMITS.smsMax : LIMITS.bodyMax;
    if (d.body.length > max) fields.body = `The message is too long (at most ${max} characters)`;
    for (const f of ["subject", "body"] as const) {
      const bad = unknownPlaceholders(d[f]);
      if (bad.length) fields[f] = `Unknown placeholder: ${bad.map((b) => `{{${b}}}`).join(", ")}`;
    }
  }
  if (Object.keys(fields).length > 0 || !d) throw new InvalidError("Check the message", fields);
  return { ...d, audience: parseAudience(d.audience) };
}

/** How many people would get it, before anything is created. Also one sample donor, for the preview. */
export async function previewAudience(orgId: string, rawAudience: unknown, rawChannel: unknown = "email") {
  const channel: Channel = rawChannel === "sms" ? "sms" : "email";
  const a = parseAudience(rawAudience);
  const r = await resolveAudience(orgId, a, channel);
  const first = r.recipients[0];
  return {
    count: r.recipients.length,
    skippedNoContact: r.skippedNoContact,
    skippedNoConsent: r.skippedNoConsent,
    tooMany: r.recipients.length > MAX_RECIPIENTS,
    sample: first ? { firstName: firstNameOf(first.name), address: first.address } : null,
  };
}

type StoredAudience = { filters: Audience; excluded: { noContact: number; noConsent: number } };

export async function queueBatch(orgId: string, actor: { userId: string }, raw: unknown): Promise<MessageBatch> {
  await requireFeature(orgId, "messaging");
  const input = parseInput(raw);

  return withTenant(orgId, async (tx) => {
    // Serialise senders of one organisation, so two clicks cannot both pass the hourly limit.
    await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, orgId)).for("update");
    const [{ recent }] = await tx.select({ recent: count() }).from(messageBatches)
      .where(and(eq(messageBatches.organizationId, orgId), gte(messageBatches.createdAt, new Date(Date.now() - 3_600_000))));
    if (recent >= MAX_BATCHES_PER_HOUR) throw new ConflictError(`You can send at most ${MAX_BATCHES_PER_HOUR} messages per hour. Try again later.`);

    const audience = await resolveAudienceTx(tx, orgId, input.audience, input.channel);
    if (audience.recipients.length === 0) throw new InvalidError("There is no one to send this to. Nobody in this audience agreed to receive it.", { audience: "No one to send to" });
    if (audience.recipients.length > MAX_RECIPIENTS) throw new InvalidError(`A message can go to at most ${MAX_RECIPIENTS} people. Narrow the audience and send again.`, { audience: `Too many people (${audience.recipients.length})` });

    let templateId: string | null = null;
    if (input.templateId) {
      const r = await tx.execute<{ id: string }>(sql`select id from message_templates where id = ${input.templateId} and organization_id = ${orgId}`);
      templateId = r.rows[0]?.id ?? null;
    }
    const stored: StoredAudience = { filters: input.audience, excluded: { noContact: audience.skippedNoContact, noConsent: audience.skippedNoConsent } };
    const [batch] = await tx.insert(messageBatches).values({
      organizationId: orgId, templateId, channel: input.channel, subject: input.subject, body: input.body, audience: stored,
      recipientCount: audience.recipients.length, createdBy: actor.userId,
    }).returning();
    for (let i = 0; i < audience.recipients.length; i += 500) {
      await tx.insert(messageRecipients).values(audience.recipients.slice(i, i + 500).map((r) => ({ organizationId: orgId, batchId: batch.id, donorId: r.id, address: r.address })));
    }
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actor.userId, action: "message.sent", entityType: "message_batch", entityId: batch.id,
      after: { channel: input.channel, recipientCount: audience.recipients.length, excluded: stored.excluded, subject: input.subject },
    });
    await enqueueJob(tx, { type: "send_message_batch", organizationId: orgId, payload: { batchId: batch.id }, dedupeKey: `send_message_batch:${batch.id}` });
    return batch;
  });
}

/** Puts failed recipients back in the queue. Sent ones are never touched. */
export async function retryFailed(orgId: string, actor: { userId: string }, batchId: string): Promise<MessageBatch> {
  await requireFeature(orgId, "messaging");
  const batch = await getBatch(orgId, batchId);
  return withTenant(orgId, async (tx) => {
    const reset = await tx.update(messageRecipients).set({ status: "pending", detail: null })
      .where(and(eq(messageRecipients.batchId, batch.id), eq(messageRecipients.organizationId, orgId), eq(messageRecipients.status, "failed"))).returning({ id: messageRecipients.id });
    if (reset.length === 0) throw new ConflictError("Nothing failed in this message, so there is nothing to retry");
    const [b] = await tx.update(messageBatches).set({ status: "queued", finishedAt: null }).where(eq(messageBatches.id, batch.id)).returning();
    await writeAudit(tx, { organizationId: orgId, actorUserId: actor.userId, action: "message.sent", entityType: "message_batch", entityId: batch.id, after: { retried: reset.length }, reason: "retry of failed recipients" });
    await enqueueJob(tx, { type: "send_message_batch", organizationId: orgId, payload: { batchId: batch.id }, dedupeKey: `send_message_batch:${batch.id}:retry:${Date.now()}` });
    return b;
  });
}

// ---------- reading ----------
export async function listBatches(orgId: string, limit = 50): Promise<MessageBatch[]> {
  return withTenant(orgId, (tx) => tx.select().from(messageBatches).where(eq(messageBatches.organizationId, orgId)).orderBy(desc(messageBatches.createdAt)).limit(limit));
}

export async function getBatch(orgId: string, id: string): Promise<MessageBatch> {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Message not found");
  const [b] = await withTenant(orgId, (tx) => tx.select().from(messageBatches).where(and(eq(messageBatches.id, id), eq(messageBatches.organizationId, orgId))).limit(1));
  if (!b) throw new NotFoundError("Message not found");
  return b;
}

export type RecipientProblem = { donorId: string; donorName: string | null; address: string; status: string; detail: string | null };

export async function getBatchDetail(orgId: string, id: string) {
  const batch = await getBatch(orgId, id);
  const problems = await withTenant(orgId, (tx) =>
    tx.select({ donorId: messageRecipients.donorId, donorName: donors.name, address: messageRecipients.address, status: messageRecipients.status, detail: messageRecipients.detail })
      .from(messageRecipients).leftJoin(donors, eq(donors.id, messageRecipients.donorId))
      .where(and(eq(messageRecipients.batchId, id), eq(messageRecipients.organizationId, orgId), sql`${messageRecipients.status} in ('failed','skipped')`))
      .orderBy(asc(messageRecipients.status), asc(messageRecipients.createdAt)).limit(100));
  const audience = batch.audience as Partial<StoredAudience>;
  return { batch, problems: problems as RecipientProblem[], excluded: audience.excluded ?? { noContact: 0, noConsent: 0 } };
}

// ---------- the worker side ----------
const shortMessage = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 200);

type BatchContext = { orgName: string; address: string | null; campaignTitle: string };

async function loadContext(orgId: string, batch: MessageBatch): Promise<BatchContext> {
  return withTenant(orgId, async (tx) => {
    const [o] = await tx.select({ name: organizations.name, legalName: organizations.legalName, address: organizations.address }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
    const filters = (batch.audience as Partial<StoredAudience>).filters;
    let campaignTitle = "";
    if (filters?.campaignId) {
      const [c] = await tx.select({ title: campaigns.title }).from(campaigns).where(and(eq(campaigns.id, filters.campaignId), eq(campaigns.organizationId, orgId))).limit(1);
      campaignTitle = c?.title ?? "";
    }
    return { orgName: o?.legalName?.trim() || o?.name || "", address: o?.address?.trim() || null, campaignTitle };
  });
}

/** Sends every pending recipient of a batch. Safe to call again: only pending recipients are touched. */
export async function processBatch(orgId: string, batchId: string): Promise<{ sent: number; failed: number; skipped: number }> {
  const batch = await getBatch(orgId, batchId);
  const ctx = await loadContext(orgId, batch);
  await withTenant(orgId, (tx) => tx.update(messageBatches).set({ status: "sending", startedAt: sql`coalesce(${messageBatches.startedAt}, now())` }).where(eq(messageBatches.id, batchId)));

  for (;;) {
    const pending = await withTenant(orgId, (tx) =>
      tx.select().from(messageRecipients)
        .where(and(eq(messageRecipients.batchId, batchId), eq(messageRecipients.organizationId, orgId), eq(messageRecipients.status, "pending")))
        .orderBy(asc(messageRecipients.createdAt), asc(messageRecipients.id)).limit(50));
    if (pending.length === 0) break;
    for (const r of pending) await sendOne(orgId, batch, ctx, r);
  }

  return withTenant(orgId, async (tx) => {
    const rows = await tx.select({ status: messageRecipients.status, n: count() }).from(messageRecipients)
      .where(and(eq(messageRecipients.batchId, batchId), eq(messageRecipients.organizationId, orgId))).groupBy(messageRecipients.status);
    const n = (...s: string[]) => rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + r.n, 0);
    const out = { sent: n("sent", "simulated"), failed: n("failed"), skipped: n("skipped") };
    await tx.update(messageBatches).set({ status: "done", sentCount: out.sent, failedCount: out.failed, skippedCount: out.skipped, finishedAt: new Date() }).where(eq(messageBatches.id, batchId));
    return out;
  });
}

async function markRecipient(orgId: string, id: string, status: "sent" | "failed" | "skipped" | "simulated", detail: string | null) {
  await withTenant(orgId, (tx) =>
    tx.update(messageRecipients).set({ status, detail, sentAt: status === "sent" || status === "simulated" ? new Date() : null })
      .where(and(eq(messageRecipients.id, id), eq(messageRecipients.organizationId, orgId), eq(messageRecipients.status, "pending"))));
}

async function sendOne(orgId: string, batch: MessageBatch, ctx: BatchContext, r: typeof messageRecipients.$inferSelect): Promise<void> {
  // Consent is read fresh, right now.
  const [d] = await withTenant(orgId, (tx) => tx.select().from(donors).where(and(eq(donors.id, r.donorId), eq(donors.organizationId, orgId))).limit(1));
  const email = batch.channel === "email";
  const address = email ? d?.email?.trim() : d?.phone?.trim();
  if (!d || !(email ? d.consentEmail : d.consentSms)) return markRecipient(orgId, r.id, "skipped", "Unsubscribed or no longer agrees to messages");
  if (!address) return markRecipient(orgId, r.id, "skipped", email ? "No email address any more" : "No phone number any more");

  const values: TemplateValues = { first_name: firstNameOf(d.name), organisation: ctx.orgName, campaign_title: ctx.campaignTitle };
  const body = fillTemplate(batch.body, values);
  try {
    if (email) {
      const raw = newToken();
      await withTenant(orgId, (tx) => tx.insert(unsubscribeTokens).values({ organizationId: orgId, donorId: d.id, tokenHash: hashToken(raw) }));
      const url = unsubscribeUrl(raw);
      const footer = ["", "--", ctx.orgName, ...(ctx.address ? [ctx.address] : []), "", `You get this because you agreed to hear from ${ctx.orgName}.`, `Unsubscribe: ${url}`].join("\n");
      await sendEmail({
        to: address, subject: fillTemplate(batch.subject, values), text: `${body}\n${footer}\n`,
        headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      });
      await markRecipient(orgId, r.id, "sent", null);
    } else {
      const res = await sendSms({ to: address, text: `${body} Reply STOP to opt out.` });
      await markRecipient(orgId, r.id, res.status === "simulated" ? "simulated" : "sent", null);
    }
  } catch (e) {
    await markRecipient(orgId, r.id, "failed", shortMessage(e));
  }
}
