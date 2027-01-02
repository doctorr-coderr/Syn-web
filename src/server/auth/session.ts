// Session storage. The cookie holds a random token; the database holds only its hash.
// Sessions and users are read at sign-in, before any organisation is known, so these tables
// are not under row-level security (decision in Phase 1): the checks live in this service code.
import { and, eq, gt } from "drizzle-orm";
import { db } from "../db/client";
import { sessions, userRoles, users } from "../db/schema";
import { generateToken, hashToken } from "./token";

export const SESSION_COOKIE = "syn_session";
export const SESSION_DAYS = 7;

export type Role = (typeof userRoles)[number];

/** What getCurrentUser() returns (Phase 2 contract). */
export type CurrentUser = {
  id: string;
  organizationId: string;
  email: string;
  role: Role;
  status: "active" | "invited" | "deactivated";
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Same as createSession, inside a transaction the caller already opened (so an audit entry can be saved with it). */
export async function createSessionTx(tx: Tx, userId: string, now = new Date()) {
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await tx.insert(sessions).values({ userId, tokenHash: hashToken(token), expiresAt });
  return { token, expiresAt };
}

/** Create a session for a user. Returns the plain token (put it in the cookie) and its expiry. */
export async function createSession(userId: string, now = new Date()) {
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(sessions).values({ userId, tokenHash: hashToken(token), expiresAt });
  return { token, expiresAt };
}

/**
 * Find the signed-in user for a cookie token, or null.
 * Null when the token is unknown, the session has expired, or the user is not active
 * (so a deactivated user is signed out on their very next request).
 */
export async function getUserForToken(token: string, now = new Date()): Promise<CurrentUser | null> {
  if (!token) return null;
  const rows = await db
    .select({
      id: users.id,
      organizationId: users.organizationId,
      email: users.email,
      role: users.role,
      status: users.status,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, now)))
    .limit(1);
  const user = rows[0];
  if (!user || user.status !== "active") return null;
  return user;
}

/** Sign out one browser: remove the session that belongs to this token. */
export async function deleteSessionByToken(token: string): Promise<void> {
  if (!token) return;
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}

/** End every session of a user (used when deactivating them, and after a password reset). */
export async function deleteSessionsForUser(userId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}
