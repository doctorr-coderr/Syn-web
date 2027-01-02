// Message templates: a saved subject and body with placeholders. Plus only for writing; reading is always allowed.
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "../audit";
import { messageBatches, messageTemplates } from "../db/schema";
import { withTenant } from "../db/tenant";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";
import { requireFeature } from "../tiers/features";
import { LIMITS, unknownPlaceholders } from "./template";

export type MessageTemplate = typeof messageTemplates.$inferSelect;

const text = (label: string, max: number) =>
  z.string({ error: `${label} is required` }).trim().min(1, { error: `${label} is required` }).max(max, { error: `${label} is too long (at most ${max} characters)` });

export const templateSchema = z.object({
  name: text("Name", LIMITS.nameMax),
  subject: text("Subject", LIMITS.subjectMax),
  body: text("Message", LIMITS.bodyMax),
});

/** Parses and checks placeholders. Throws InvalidError with per-field messages. */
export function parseTemplateInput(raw: unknown) {
  const r = templateSchema.safeParse(raw);
  const fields: Record<string, string> = {};
  if (!r.success) for (const i of r.error.issues) fields[String(i.path[0] ?? "form")] ??= i.message;
  else {
    for (const f of ["subject", "body"] as const) {
      const bad = unknownPlaceholders(r.data[f]);
      if (bad.length) fields[f] = `Unknown placeholder: ${bad.map((b) => `{{${b}}}`).join(", ")}`;
    }
  }
  if (Object.keys(fields).length > 0) throw new InvalidError("Check the template", fields);
  return (r as z.ZodSafeParseSuccess<z.infer<typeof templateSchema>>).data;
}

const isUnique = (e: unknown) => {
  const code = (x: unknown) => (x && typeof x === "object" ? (x as { code?: unknown }).code : undefined);
  return code(e) === "23505" || code((e as { cause?: unknown } | null)?.cause) === "23505";
};

export async function listTemplates(orgId: string): Promise<MessageTemplate[]> {
  return withTenant(orgId, (tx) => tx.select().from(messageTemplates).where(eq(messageTemplates.organizationId, orgId)).orderBy(asc(messageTemplates.name)));
}

export async function getTemplate(orgId: string, id: string): Promise<MessageTemplate> {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Template not found");
  const [t] = await withTenant(orgId, (tx) => tx.select().from(messageTemplates).where(and(eq(messageTemplates.id, id), eq(messageTemplates.organizationId, orgId))).limit(1));
  if (!t) throw new NotFoundError("Template not found");
  return t;
}

export async function createTemplate(orgId: string, actor: { userId: string }, raw: unknown): Promise<MessageTemplate> {
  await requireFeature(orgId, "messaging");
  const input = parseTemplateInput(raw);
  try {
    return await withTenant(orgId, async (tx) => {
      const [t] = await tx.insert(messageTemplates).values({ organizationId: orgId, createdBy: actor.userId, ...input }).returning();
      await writeAudit(tx, { organizationId: orgId, actorUserId: actor.userId, action: "message.template_saved", entityType: "message_template", entityId: t.id, after: { name: t.name } });
      return t;
    });
  } catch (e) {
    if (isUnique(e)) throw new ConflictError("A template with this name already exists", { name: "A template with this name already exists" });
    throw e;
  }
}

export async function updateTemplate(orgId: string, actor: { userId: string }, id: string, raw: unknown): Promise<MessageTemplate> {
  await requireFeature(orgId, "messaging");
  const input = parseTemplateInput(raw);
  const before = await getTemplate(orgId, id);
  try {
    return await withTenant(orgId, async (tx) => {
      const [t] = await tx.update(messageTemplates).set(input).where(and(eq(messageTemplates.id, id), eq(messageTemplates.organizationId, orgId))).returning();
      await writeAudit(tx, { organizationId: orgId, actorUserId: actor.userId, action: "message.template_saved", entityType: "message_template", entityId: id, before: { name: before.name }, after: { name: t.name } });
      return t;
    });
  } catch (e) {
    if (isUnique(e)) throw new ConflictError("A template with this name already exists", { name: "A template with this name already exists" });
    throw e;
  }
}

/** Allowed on every plan. Past batches keep their own copy of the text, so history is unchanged. */
export async function deleteTemplate(orgId: string, actor: { userId: string }, id: string): Promise<void> {
  const t = await getTemplate(orgId, id);
  await withTenant(orgId, async (tx) => {
    await tx.update(messageBatches).set({ templateId: null }).where(and(eq(messageBatches.templateId, id), eq(messageBatches.organizationId, orgId)));
    await tx.delete(messageTemplates).where(and(eq(messageTemplates.id, id), eq(messageTemplates.organizationId, orgId)));
    await writeAudit(tx, { organizationId: orgId, actorUserId: actor.userId, action: "message.template_saved", entityType: "message_template", entityId: id, before: { name: t.name }, after: null, reason: "deleted" });
  });
}
