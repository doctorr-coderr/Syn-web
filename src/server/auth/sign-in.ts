// Staff sign-in (FR-001) with the lockout rule from SDS section 8:
// five wrong passwords lock the account for 15 minutes.
import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { writeAudit } from "../audit";
import { users } from "../db/schema";
import { withTenant } from "../db/tenant";
import { UnauthorizedError } from "../http/errors";
import { hashPassword, verifyPassword } from "./password";
import { signInSchema } from "./schemas";
import { createSessionTx, type CurrentUser } from "./session";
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

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Count one more wrong password. Returns the unlock time when this one reached the limit. Call with the user's row locked. */
async function recordFailure(tx: Tx, userId: string, attemptsSoFar: number, now: Date): Promise<Date | null> {
  const attempts = attemptsSoFar + 1;
  if (attempts >= MAX_FAILED_ATTEMPTS) {
    const lockedUntil = new Date(now.getTime() + LOCK_MINUTES * 60 * 1000);
    await tx.update(users).set({ lockedUntil, failedLoginAttempts: 0 }).where(eq(users.id, userId));
    return lockedUntil;
  }
  await tx.update(users).set({ failedLoginAttempts: attempts }).where(eq(users.id, userId));
  return null;
}

export type SignInResult = { user: CurrentUser; token: string; expiresAt: Date };

type Attempt =
  | { kind: "ok"; user: CurrentUser }
  | { kind: "locked"; lockedUntil: Date }
  | { kind: "wrong" };

export async function signIn(input: z.input<typeof signInSchema>, now = new Date()): Promise<SignInResult> {
  const { email, password } = signInSchema.parse(input);

  const [found] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (!found) {
    await verifyPassword(password, await getDummyHash());
    throw new UnauthorizedError(WRONG_CREDENTIALS);
  }

  // Attempts on one account are handled one at a time: the row stays locked from the lock check
  // until the failure is counted. Without this, 30 requests sent together would all pass the
  // "is it locked?" check before any of them was counted. "no key update" blocks other attempts on
  // this row but still lets other tables (sessions) point at it.
  // The outcome is returned, not thrown, so the failure count is saved before the error is raised.
  const attempt = await db.transaction(async (tx): Promise<Attempt> => {
    const [user] = await tx.select().from(users).where(eq(users.id, found.id)).for("no key update");
    if (!user) return { kind: "wrong" };

    // While locked, even the right password is refused.
    if (user.lockedUntil && user.lockedUntil > now) return { kind: "locked", lockedUntil: user.lockedUntil };

    const passwordOk = await verifyPassword(password, user.passwordHash);
    if (!passwordOk) {
      if (user.status === "active") {
        const lockedUntil = await recordFailure(tx, user.id, user.failedLoginAttempts, now);
        if (lockedUntil) return { kind: "locked", lockedUntil };
      }
      return { kind: "wrong" };
    }

    // Deactivated or not-yet-accepted accounts cannot sign in, and get the same message.
    if (user.status !== "active") return { kind: "wrong" };

    if (user.failedLoginAttempts > 0 || user.lockedUntil) {
      await tx.update(users).set({ failedLoginAttempts: 0, lockedUntil: null }).where(eq(users.id, user.id));
    }
    return {
      kind: "ok",
      user: {
        id: user.id,
        organizationId: user.organizationId,
        email: user.email,
        role: user.role,
        status: user.status,
      },
    };
  });

  if (attempt.kind === "locked") throw new UnauthorizedError(lockedMessage(attempt.lockedUntil, now));
  if (attempt.kind === "wrong") throw new UnauthorizedError(WRONG_CREDENTIALS);

  // The session and its audit entry are saved together. Only a successful sign-in is written: a failed one writes
  // nothing, so the typed email (which may be a stranger's, or a password typed into the email box) is never stored.
  const { token, expiresAt } = await withTenant(attempt.user.organizationId, async (tx) => {
    const created = await createSessionTx(tx, attempt.user.id, now);
    await writeAudit(tx, {
      organizationId: attempt.user.organizationId, actorUserId: attempt.user.id,
      action: "auth.sign_in", entityType: "user", entityId: attempt.user.id,
    });
    return created;
  });
  return { user: attempt.user, token, expiresAt };
}
