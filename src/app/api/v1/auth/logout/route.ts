// POST /api/v1/auth/logout: end this browser's session. Safe to call when already signed out.
import { clearSessionCookie, readSessionCookie } from "@/server/auth/cookie";
import { deleteSessionByToken } from "@/server/auth/session";
import { withErrorHandling } from "@/server/http/handler";

export const POST = withErrorHandling(async () => {
  const token = await readSessionCookie();
  if (token) await deleteSessionByToken(token);
  await clearSessionCookie();
  return new Response(null, { status: 204 });
});
