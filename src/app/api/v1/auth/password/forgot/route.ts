// POST /api/v1/auth/password/forgot: always answers the same, whether or not the email has an account.
import { forgotPasswordSchema } from "@/server/auth/schemas";
import { requestPasswordReset } from "@/server/auth/password-reset";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";

export const POST = withErrorHandling(async (req) => {
  const input = forgotPasswordSchema.parse(await readJson(req));
  await requestPasswordReset(input);
  return Response.json({ ok: true });
});
