import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { organizations, sessions, users } from "../../src/server/db/schema";
import { hashPassword } from "../../src/server/auth/password";
import {
  createSession,
  deleteSessionByToken,
  deleteSessionsForUser,
  getUserForToken,
} from "../../src/server/auth/session";

const tag = `auth${Date.now()}`;
let orgId: string;
let userId: string;

beforeAll(async () => {
  const [org] = await db.insert(organizations).values({ name: "Auth Test Org", slug: tag }).returning();
  orgId = org.id;
  const [u] = await db
    .insert(users)
    .values({
      organizationId: orgId,
      email: `${tag}@example.com`,
      passwordHash: await hashPassword("a-long-test-password"),
      role: "admin",
    })
    .returning();
  userId = u.id;
});

afterAll(async () => {
  const ids = await db.select({ id: users.id }).from(users).where(eq(users.organizationId, orgId));
  if (ids.length) await db.delete(sessions).where(inArray(sessions.userId, ids.map((r) => r.id)));
  await db.delete(users).where(eq(users.organizationId, orgId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await pool.end();
});

describe("sessions", () => {
  it("a new session finds its user, with the fields in the contract", async () => {
    const { token } = await createSession(userId);
    expect(await getUserForToken(token)).toEqual({
      id: userId,
      organizationId: orgId,
      email: `${tag}@example.com`,
      role: "admin",
      status: "active",
    });
  });

  it("stores only a hash, never the token itself", async () => {
    const { token } = await createSession(userId);
    const rows = await db.select().from(sessions).where(eq(sessions.userId, userId));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.tokenHash).not.toBe(token);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("returns null for an unknown or empty token", async () => {
    expect(await getUserForToken("not-a-real-token")).toBeNull();
    expect(await getUserForToken("")).toBeNull();
  });

  it("returns null once the session has expired (7 days)", async () => {
    const { token } = await createSession(userId);
    const sixDays = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000);
    const eightDays = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    expect(await getUserForToken(token, sixDays)).not.toBeNull();
    expect(await getUserForToken(token, eightDays)).toBeNull();
  });

  it("signing out removes that session only", async () => {
    const a = await createSession(userId);
    const b = await createSession(userId);
    await deleteSessionByToken(a.token);
    expect(await getUserForToken(a.token)).toBeNull();
    expect(await getUserForToken(b.token)).not.toBeNull();
  });

  it("a deactivated user is signed out on their next request, and can return if reactivated", async () => {
    const { token } = await createSession(userId);
    await db.update(users).set({ status: "deactivated" }).where(eq(users.id, userId));
    expect(await getUserForToken(token)).toBeNull();
    await db.update(users).set({ status: "active" }).where(eq(users.id, userId));
    expect(await getUserForToken(token)).not.toBeNull();
  });

  it("deleteSessionsForUser ends every session of that user", async () => {
    const a = await createSession(userId);
    const b = await createSession(userId);
    await deleteSessionsForUser(userId);
    expect(await getUserForToken(a.token)).toBeNull();
    expect(await getUserForToken(b.token)).toBeNull();
  });
});
