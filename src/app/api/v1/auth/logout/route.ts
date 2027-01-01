// POST /api/v1/auth/logout: end this browser's session. Safe to call when already signed out.
import { clearSessionCookie, readSessionCookie } from "@/server/auth/cookie";
import { signOut } from "@/server/auth/sign-out";
import { withErrorHandling } from "@/server/http/handler";

export const POST = withErrorHandling(async () => {
  const token = await readSessionCookie();
  await signOut(token);
  await clearSessionCookie();
  return new Response(null, { status: 204 });
});
