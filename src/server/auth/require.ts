// The one-line guard for route handlers:
//
//   const user = await requirePermission("team.invite");
//
// It throws UnauthorizedError (401) when nobody is signed in or the user is not active, and
// ForbiddenError (403) when the role may not do this. withErrorHandling turns both into the
// standard error response.
import { assertCan, type Action } from "../permissions";
import { UnauthorizedError } from "../http/errors";
import { getCurrentUser } from "./current-user";
import type { CurrentUser } from "./session";

export async function requirePermission(action: Action): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  assertCan(user, action);
  return user;
}
