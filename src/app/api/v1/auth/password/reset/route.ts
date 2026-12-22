// POST /api/v1/auth/password/reset: new password plus the token from the emailed link.
import { resetPasswordSchema } from "@/server/auth/schemas";
import { resetPassword } from "@/server/auth/password-reset";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";

export const POST = withErrorHandling(async (req) => {
  const input = resetPasswordSchema.parse(await readJson(req));
  await resetPassword(input);
  return Response.json({ ok: true });
});
