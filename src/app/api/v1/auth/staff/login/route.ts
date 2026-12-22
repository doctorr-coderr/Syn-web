// POST /api/v1/auth/staff/login: email and password in, session cookie out (FR-001).
import { setSessionCookie } from "@/server/auth/cookie";
import { signInSchema } from "@/server/auth/schemas";
import { signIn } from "@/server/auth/sign-in";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";

export const POST = withErrorHandling(async (req) => {
  const input = signInSchema.parse(await readJson(req));
  const { user, token, expiresAt } = await signIn(input);
  await setSessionCookie(token, expiresAt);
  return Response.json({ user });
});
