import { and, asc, eq } from "drizzle-orm";
import { writeAudit } from "../audit";
import { db } from "../db/client";
import { sessions, userRoles, users } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { Role } from "../permissions";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// users has no row-level security (it is read at sign-in), so EVERY query here
// filters by organizationId in code. Keep it that way.

export async function listMembers(organizationId: string) {
  return db
    .select({ id: users.id, email: users.email, role: users.role, status: users.status, createdAt: users.createdAt })
    .from(users)
    .where(eq(users.organizationId, organizationId))
    .orderBy(asc(users.createdAt));
}

async function loadTarget(tx: Tx, organizationId: string, userId: string) {
  const [target] = await tx
    .select({ id: users.id, role: users.role, status: users.status })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.organizationId, organizationId)))
    .limit(1);
  if (!target) throw new NotFoundError("Team member not found");
  return target;
}

/** Locks the organisation's active admins, so two people cannot remove the last two at once. */
async function assertAnotherActiveAdmin(tx: Tx, organizationId: string, targetId: string) {
  const admins = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.organizationId, organizationId), eq(users.role, "admin"), eq(users.status, "active")))
    .for("update");
  if (admins.every((a) => a.id === targetId)) {
    throw new ConflictError("An organisation must keep at least one active admin");
  }
}

export async function changeRole(input: { organizationId: string; userId: string; role: Role; actorId?: string | null }) {
  if (!userRoles.includes(input.role)) throw new InvalidError("Choose a valid role", { role: "Choose a valid role" });
  return withTenant(input.organizationId, async (tx) => {
    const target = await loadTarget(tx, input.organizationId, input.userId);
    if (target.role === "admin" && target.status === "active" && input.role !== "admin") {
      await assertAnotherActiveAdmin(tx, input.organizationId, target.id);
    }
    const [row] = await tx
      .update(users)
      .set({ role: input.role })
      .where(and(eq(users.id, target.id), eq(users.organizationId, input.organizationId)))
      .returning({ id: users.id, role: users.role });
    if (target.role !== input.role) {
      await writeAudit(tx, {
        organizationId: input.organizationId, actorUserId: input.actorId ?? null, action: "team.role_changed",
        entityType: "user", entityId: target.id, before: { role: target.role }, after: { role: input.role },
      });
    }
    return row;
  });
}

/** Deactivates the user and ends all their sessions in one transaction. */
export async function deactivateUser(input: { organizationId: string; actorId: string; userId: string }) {
  if (input.actorId === input.userId) throw new InvalidError("You cannot deactivate yourself");
  return withTenant(input.organizationId, async (tx) => {
    const target = await loadTarget(tx, input.organizationId, input.userId);
    if (target.status === "deactivated") return { id: target.id, status: "deactivated" as const };
    if (target.role === "admin") await assertAnotherActiveAdmin(tx, input.organizationId, target.id);
    await tx
      .update(users)
      .set({ status: "deactivated" })
      .where(and(eq(users.id, target.id), eq(users.organizationId, input.organizationId)));
    await tx.delete(sessions).where(eq(sessions.userId, target.id));
    await writeAudit(tx, {
      organizationId: input.organizationId, actorUserId: input.actorId, action: "team.deactivated",
      entityType: "user", entityId: target.id, before: { status: target.status }, after: { status: "deactivated" },
    });
    return { id: target.id, status: "deactivated" as const };
  });
}

export async function reactivateUser(input: { organizationId: string; userId: string; actorId?: string | null }) {
  return withTenant(input.organizationId, async (tx) => {
    const target = await loadTarget(tx, input.organizationId, input.userId);
    await tx
      .update(users)
      .set({ status: "active" })
      .where(and(eq(users.id, target.id), eq(users.organizationId, input.organizationId)));
    if (target.status !== "active") {
      await writeAudit(tx, {
        organizationId: input.organizationId, actorUserId: input.actorId ?? null, action: "team.reactivated",
        entityType: "user", entityId: target.id, before: { status: target.status }, after: { status: "active" },
      });
    }
    return { id: target.id, status: "active" as const };
  });
}
