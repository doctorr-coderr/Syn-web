// Staff sign-in (FR-001) with the lockout rule from SDS section 8:
// five wrong passwords lock the account for 15 minutes.
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client";
import { users } from "../db/schema";
import { UnauthorizedError } from "../http/errors";
import { hashPassword, verifyPassword } from "./password";
import { signInSchema } from "./schemas";
import { createSession, type CurrentUser } from "./session";
import type { z } from "zod";

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;

// The same message for an unknown email, a wrong password and an inactive account,
// so nobody can use the form to find out which emails have accounts.
const WRONG_CREDENTIALS = "Wrong email or password";

// An unknown email still costs one password check, so response time does not give it away.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hashPassword("not-a-real-password-for-timing"));

function lockedMessage(lockedUntil: Date, now: Date): string {
  const minutes = Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 60000));
  return `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

async function recordFailure(userId: string, now: Date): Promise<Date | null> {
  const [row] = await db
    .update(users)
    .set({ failedLoginAttempts: sql`${users.failedLoginAttempts} + 1` })
    .where(eq(users.id, userId))
    .returning({ attempts: users.failedLoginAttempts });
  if (row && row.attempts >= MAX_FAILED_ATTEMPTS) {
    const lockedUntil = new Date(now.getTime() + LOCK_MINUTES * 60 * 1000);
    await db.update(users).set({ lockedUntil, failedLoginAttempts: 0 }).where(eq(users.id, userId));
    return lockedUntil;
  }
  return null;
}

export type SignInResult = { user: CurrentUser; token: string; expiresAt: Date };

export async function signIn(input: z.input<typeof signInSchema>, now = new Date()): Promise<SignInResult> {
  const { email, password } = signInSchema.parse(input);

  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (!user) {
    await verifyPassword(password, await getDummyHash());
    throw new UnauthorizedError(WRONG_CREDENTIALS);
  }

  // While locked, even the right password is refused.
  if (user.lockedUntil && user.lockedUntil > now) {
    throw new UnauthorizedError(lockedMessage(user.lockedUntil, now));
  }

  const passwordOk = await verifyPassword(password, user.passwordHash);
  if (!passwordOk) {
    if (user.status === "active") {
      const lockedUntil = await recordFailure(user.id, now);
      if (lockedUntil) throw new UnauthorizedError(lockedMessage(lockedUntil, now));
    }
    throw new UnauthorizedError(WRONG_CREDENTIALS);
  }

  // Deactivated or not-yet-accepted accounts cannot sign in, and get the same message.
  if (user.status !== "active") throw new UnauthorizedError(WRONG_CREDENTIALS);

  if (user.failedLoginAttempts > 0 || user.lockedUntil) {
    await db.update(users).set({ failedLoginAttempts: 0, lockedUntil: null }).where(eq(users.id, user.id));
  }

  const { token, expiresAt } = await createSession(user.id, now);
  return {
    user: {
      id: user.id,
      organizationId: user.organizationId,
      email: user.email,
      role: user.role,
      status: user.status,
    },
    token,
    expiresAt,
  };
}
