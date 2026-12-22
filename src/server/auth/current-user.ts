import { readSessionCookie } from "./cookie";
import { getUserForToken, type CurrentUser } from "./session";

export type { CurrentUser };

/**
 * The signed-in user, or null (Phase 2 contract).
 * Null when there is no cookie, the session is expired, or the user's status is not "active".
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const token = await readSessionCookie();
  if (!token) return null;
  return getUserForToken(token);
}
