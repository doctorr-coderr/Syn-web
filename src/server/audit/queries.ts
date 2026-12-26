// Reading the audit trail (FR-068). The writer is in ./index.ts.
import { and, count, desc, eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import { auditLog, users } from "../db/schema";
import { withTenant } from "../db/tenant";

export const listAuditSchema = z.object({
  entityType: z.string().trim().max(40).optional(),
  entityId: z.uuid().optional(),
  action: z.string().trim().max(60).optional(),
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
  const filters: SQL[] = [eq(auditLog.organizationId, orgId)];
  if (f.entityType) filters.push(eq(auditLog.entityType, f.entityType));
  if (f.entityId) filters.push(eq(auditLog.entityId, f.entityId));
  if (f.action) filters.push(eq(auditLog.action, f.action));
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
