// POST /api/v1/invitations/:token/accept  { password }: public. Creates the account and signs the person in.
import { setSessionCookie } from "@/server/auth/cookie";
import { hashPassword } from "@/server/auth/password";
import { createSession } from "@/server/auth/session";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";
import { acceptInvitation } from "@/server/team/invitations";
import { acceptInviteSchema } from "@/server/team/schemas";

type Ctx = { params: Promise<{ token: string }> };

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const { token } = await ctx.params;
  const { password } = acceptInviteSchema.parse(await readJson(req));
  const passwordHash = await hashPassword(password);
  const user = await acceptInvitation({ token, passwordHash });
  const session = await createSession(user.id);
  await setSessionCookie(session.token, session.expiresAt);
  return Response.json({ user: { ...user, status: "active" as const } }, { status: 201 });
});
