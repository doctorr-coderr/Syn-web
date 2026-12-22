// Forgot and reset password (FR-006): a link valid for 1 hour that works once.
// Only the hash of the link's token is stored. The email goes through the email adapter,
// which prints it to the terminal for now.
import { and, eq, gt, isNull } from "drizzle-orm";
import type { z } from "zod";
import { sendEmail } from "../adapters/email";
import { db } from "../db/client";
import { passwordResetTokens, sessions, users } from "../db/schema";
import { InvalidError } from "../http/errors";
import { hashPassword } from "./password";
import { forgotPasswordSchema, resetPasswordSchema } from "./schemas";
import { generateToken, hashToken } from "./token";

export const RESET_HOURS = 1;

/**
 * Send a reset link if the email belongs to an active account. Always returns normally,
 * so the caller can show the same message either way and nobody learns which emails exist.
 */
export async function requestPasswordReset(input: z.input<typeof forgotPasswordSchema>, now = new Date()): Promise<void> {
  const { email } = forgotPasswordSchema.parse(input);

  const [user] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.email, email), eq(users.status, "active")))
    .limit(1);
  if (!user) return;

  // A new request cancels the older unused links.
  await db
    .update(passwordResetTokens)
    .set({ usedAt: now })
    .where(and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.usedAt)));

  const token = generateToken();
  await db.insert(passwordResetTokens).values({
    userId: user.id,
    tokenHash: hashToken(token),
    expiresAt: new Date(now.getTime() + RESET_HOURS * 60 * 60 * 1000),
  });

  const base = process.env.APP_URL ?? "http://localhost:3000";
  await sendEmail({
    to: user.email,
    subject: "Reset your Syn password",
    text:
      `Someone asked to reset the password for your Syn account.\n\n` +
      `Open this link within ${RESET_HOURS} hour to choose a new password:\n` +
      `${base}/reset-password?token=${token}\n\n` +
      `If this was not you, you can ignore this email.`,
  });
}

/**
 * Set a new password using a reset link. The link works once. Everyone signed in as this
 * user is signed out, and any sign-in lock is cleared.
 */
export async function resetPassword(input: z.input<typeof resetPasswordSchema>, now = new Date()): Promise<void> {
  const { token, password } = resetPasswordSchema.parse(input); // a weak password is refused here, before the link is used up
  const passwordHash = await hashPassword(password);
  const bad = () => new InvalidError("This link is not valid or has expired", { token: "This link is not valid or has expired" });

  await db.transaction(async (tx) => {
    // Marking the link used and checking it happen in one statement, so two clicks cannot both win.
    const [link] = await tx
      .update(passwordResetTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(passwordResetTokens.tokenHash, hashToken(token)),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, now),
        ),
      )
      .returning({ userId: passwordResetTokens.userId });
    if (!link) throw bad();

    const updated = await tx
      .update(users)
      .set({ passwordHash, failedLoginAttempts: 0, lockedUntil: null })
      .where(and(eq(users.id, link.userId), eq(users.status, "active")))
      .returning({ id: users.id });
    if (updated.length === 0) throw bad(); // rolls back, so the link is not used up

    await tx.delete(sessions).where(eq(sessions.userId, link.userId));
  });
}
