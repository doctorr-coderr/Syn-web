// Reading the audit trail (FR-068). The writer is in ./index.ts.
import { and, count, desc, eq, gte, isNull, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { auditLog, users } from "../db/schema";
import { withTenant } from "../db/tenant";
import { InvalidError } from "../http/errors";

const realDay = (v: string) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v); };

export const listAuditSchema = z.object({
  entityType: z.string().trim().max(40).optional(),
  entityId: z.uuid().optional(),
  action: z.string().trim().max(60).optional(),
  // Phase 7: the person who acted (a user id), or "system" for entries nobody typed (webhooks, background jobs).
  actorId: z.union([z.uuid(), z.literal("system")]).optional(),
  // Calendar days (UTC), both included.
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the form 2026-01-31").refine(realDay, "That is not a real date").optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the form 2026-01-31").refine(realDay, "That is not a real date").optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListAuditInput = z.input<typeof listAuditSchema>;

export type AuditRow = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorEmail: string | null; // null = the system acted
  before: unknown;
  after: unknown;
  reason: string | null;
  createdAt: Date;
};

/** The organisation's own entries, newest first, with who did it. */
export async function listAudit(orgId: string, input: ListAuditInput | unknown = {}) {
  const f = listAuditSchema.parse(input);
  if (f.from && f.to && f.from > f.to) throw new InvalidError("The start date is after the end date", { from: "Start must not be after the end date" });
  const filters: SQL[] = [eq(auditLog.organizationId, orgId)];
  if (f.entityType) filters.push(eq(auditLog.entityType, f.entityType));
  if (f.entityId) filters.push(eq(auditLog.entityId, f.entityId));
  if (f.action) filters.push(eq(auditLog.action, f.action));
  if (f.actorId === "system") filters.push(isNull(auditLog.actorUserId));
  else if (f.actorId) filters.push(eq(auditLog.actorUserId, f.actorId));
  if (f.from) filters.push(gte(auditLog.createdAt, sql`(${f.from}::timestamp at time zone 'UTC')`));
  if (f.to) filters.push(lt(auditLog.createdAt, sql`((${f.to}::date + 1)::timestamp at time zone 'UTC')`));
  const where = and(...filters);

  return withTenant(orgId, async (tx) => {
    const [{ total }] = await tx.select({ total: count() }).from(auditLog).where(where);
    const rows = await tx
      .select({
        id: auditLog.id, action: auditLog.action, entityType: auditLog.entityType, entityId: auditLog.entityId,
        actorEmail: users.email, before: auditLog.before, after: auditLog.after, reason: auditLog.reason, createdAt: auditLog.createdAt,
      })
      .from(auditLog)
      .leftJoin(users, and(eq(users.id, auditLog.actorUserId), eq(users.organizationId, orgId)))
      .where(where)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(f.pageSize).offset((f.page - 1) * f.pageSize);
    return { entries: rows as AuditRow[], total, page: f.page, pageSize: f.pageSize };
  });
}

/** Cap for one CSV download, the same as the reports. */
export const AUDIT_EXPORT_LIMIT = 50_000;

/** Every entry that matches the filters, newest first, up to the cap. `truncated` says there were more. */
export async function auditForExport(orgId: string, input: ListAuditInput | unknown = {}) {
  const f = listAuditSchema.omit({ page: true, pageSize: true }).parse(input);
  const first = await listAudit(orgId, { ...f, page: 1, pageSize: 1 });
  const rows: AuditRow[] = [];
  for (let page = 1; rows.length < Math.min(first.total, AUDIT_EXPORT_LIMIT); page++) {
    const part = await listAudit(orgId, { ...f, page, pageSize: 100 });
    if (part.entries.length === 0) break;
    rows.push(...part.entries);
  }
  return { entries: rows.slice(0, AUDIT_EXPORT_LIMIT), total: first.total, truncated: first.total > AUDIT_EXPORT_LIMIT };
}
