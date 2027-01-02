import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { writeAudit } from "../audit";
import { db } from "../db/client";
import { invitations, organizations, userRoles, users } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { Role } from "../permissions";
import { generateToken, hashToken } from "../auth/token";
import { isUniqueViolation } from "../auth/sign-up";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";

export const INVITE_DAYS = 7;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

const NOT_VALID = "This invitation is invalid or has expired";

export async function createInvitation(input: {
  organizationId: string;
  invitedBy: string;
  email: string;
  role: Role;
}) {
  const email = normalizeEmail(input.email);
  if (!EMAIL.test(email)) throw new InvalidError("Enter a valid email address", { email: "Enter a valid email address" });
  if (!userRoles.includes(input.role)) throw new InvalidError("Choose a valid role", { role: "Choose a valid role" });

  // Emails are unique across Syn, so an address that has an account cannot be invited.
  // The message is deliberately vague so it does not reveal who uses Syn.
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing) throw new ConflictError("This email cannot be invited. It may already have an account.", { email: "This email cannot be invited" });

  const token = generateToken();
  const invitation = await withTenant(input.organizationId, async (tx) => {
    // A newer invitation replaces any pending one for the same person.
    await tx
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(and(
        eq(invitations.organizationId, input.organizationId),
        eq(invitations.email, email),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ));
    const [row] = await tx
      .insert(invitations)
      .values({
        organizationId: input.organizationId,
        email,
        role: input.role,
        invitedBy: input.invitedBy,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
      })
      .returning();
    // The entry holds the email and role only: never the link token or its hash.
    await writeAudit(tx, {
      organizationId: input.organizationId, actorUserId: input.invitedBy, action: "team.invited",
      entityType: "invitation", entityId: row.id, after: { email, role: input.role },
    });
    return row;
  });
  // The raw token exists only here. Build the link as `${APP_URL}/invite/${token}`.
  return { invitation, token };
}

/** What the accept page shows before the person chooses a password. */
export async function previewInvitation(token: string) {
  const [row] = await db
    .select({ email: invitations.email, role: invitations.role, organizationName: organizations.name })
    .from(invitations)
    .innerJoin(organizations, eq(organizations.id, invitations.organizationId))
    .where(and(
      eq(invitations.tokenHash, hashToken(token)),
      isNull(invitations.acceptedAt),
      isNull(invitations.revokedAt),
      gt(invitations.expiresAt, new Date()),
    ))
    .limit(1);
  if (!row) throw new NotFoundError(NOT_VALID);
  return row;
}

/** Creates the user. passwordHash comes from the sign-up track's hashPassword(). */
export async function acceptInvitation(input: { token: string; passwordHash: string }) {
  if (!input.passwordHash) throw new InvalidError("Password is required", { password: "Password is required" });
  try {
    return await db.transaction(async (tx) => {
      // Claim the invitation atomically: only one request can win.
      const [inv] = await tx
        .update(invitations)
        .set({ acceptedAt: new Date() })
        .where(and(
          eq(invitations.tokenHash, hashToken(input.token)),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
          gt(invitations.expiresAt, new Date()),
        ))
        .returning();
      if (!inv) throw new NotFoundError(NOT_VALID);
      const [user] = await tx
        .insert(users)
        .values({
          organizationId: inv.organizationId,
          email: inv.email,
          passwordHash: input.passwordHash,
          role: inv.role,
          status: "active",
        })
        .returning({ id: users.id, organizationId: users.organizationId, email: users.email, role: users.role });
      return user;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("This email already has an account");
    throw e;
  }
}

export async function revokeInvitation(organizationId: string, invitationId: string, actorId: string | null = null) {
  await withTenant(organizationId, async (tx) => {
    const rows = await tx
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(and(
        eq(invitations.id, invitationId),
        eq(invitations.organizationId, organizationId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ))
      .returning({ id: invitations.id, email: invitations.email, role: invitations.role });
    if (rows.length === 0) throw new NotFoundError("Invitation not found");
    await writeAudit(tx, {
      organizationId, actorUserId: actorId, action: "team.invitation_revoked",
      entityType: "invitation", entityId: rows[0].id, before: { email: rows[0].email, role: rows[0].role },
    });
  });
}

export async function listPendingInvitations(organizationId: string) {
  return db
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt })
    .from(invitations)
    .where(and(
      eq(invitations.organizationId, organizationId),
      isNull(invitations.acceptedAt),
      isNull(invitations.revokedAt),
      gt(invitations.expiresAt, new Date()),
    ))
    .orderBy(desc(invitations.createdAt));
}
