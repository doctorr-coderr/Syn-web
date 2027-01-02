// Sign out one browser, and record it (Phase 7). The session is removed and the audit entry saved together.
import { eq } from "drizzle-orm";
import { writeAudit } from "../audit";
import { sessions } from "../db/schema";
import { withTenant } from "../db/tenant";
import { getUserForToken } from "./session";
import { hashToken } from "./token";
import { db } from "../db/client";

/** Safe to call with an unknown, expired or missing token: nothing is written and nothing fails. */
export async function signOut(token: string | undefined): Promise<void> {
  if (!token) return;
  const user = await getUserForToken(token);
  if (!user) {
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    return;
  }
  await withTenant(user.organizationId, async (tx) => {
    const gone = await tx.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).returning({ id: sessions.id });
    // Two sign-out clicks at once: only the one that really removed the session writes the entry.
    if (gone.length === 0) return;
    await writeAudit(tx, {
      organizationId: user.organizationId, actorUserId: user.id,
      action: "auth.sign_out", entityType: "user", entityId: user.id,
    });
  });
}
