// Guards for pages (server components). A page cannot rely on the layout alone: when a user
// moves between pages that share a layout, Next.js does not run the layout again, so every
// page checks for itself.
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { can, type Action } from "../permissions";
import { getCurrentUser } from "./current-user";
import type { CurrentUser } from "./session";

/** The signed-in user, or a redirect to /sign-in. With an action: a redirect to /dashboard when the role may not do it. */
export async function requirePageUser(action?: Action): Promise<CurrentUser> {
  // Marks this work as per-request (it reads the clock and the database), so Next.js does not try to prerender it.
  await connection();
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (action && !can(user.role, action)) redirect("/dashboard");
  return user;
}
