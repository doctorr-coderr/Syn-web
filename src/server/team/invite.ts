import { eq } from "drizzle-orm";
import { sendEmail } from "../adapters/email";
import { db } from "../db/client";
import { organizations } from "../db/schema";
import type { Role } from "../permissions";
import { createInvitation, INVITE_DAYS } from "./invitations";

export function inviteLink(token: string): string {
  const base = process.env.APP_URL ?? "http://localhost:3000";
  return `${base}/invite/${token}`;
}

/**
 * Create an invitation, email the link, and return the link too. The admin may copy it from the
 * screen, which helps while email only prints to the terminal. Only an admin ever sees it.
 */
export async function inviteMember(input: { organizationId: string; invitedBy: string; email: string; role: Role }) {
  const { invitation, token } = await createInvitation(input);
  const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, input.organizationId));
  const link = inviteLink(token);
  await sendEmail({
    to: invitation.email,
    subject: `You are invited to join ${org?.name ?? "an organisation"} on Syn`,
    text:
      `You have been invited to join ${org?.name ?? "an organisation"} on Syn as ${input.role}.\n\n` +
      `Open this link within ${INVITE_DAYS} days to choose your password:\n${link}\n\n` +
      `If you were not expecting this, you can ignore this email.`,
  });
  return { invitation: { id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt }, link };
}
