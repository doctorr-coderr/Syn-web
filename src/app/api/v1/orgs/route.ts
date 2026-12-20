// POST /api/v1/orgs: sign up a new organisation and its first admin, and sign them in (FR-005).
import { setSessionCookie } from "@/server/auth/cookie";
import { signUpSchema } from "@/server/auth/schemas";
import { createSession } from "@/server/auth/session";
import { signUp } from "@/server/auth/sign-up";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";

export const POST = withErrorHandling(async (req) => {
  const input = signUpSchema.parse(await readJson(req));
  const { user, organization } = await signUp(input);
  const { token, expiresAt } = await createSession(user.id);
  await setSessionCookie(token, expiresAt);
  return Response.json({ user, organization }, { status: 201 });
});
