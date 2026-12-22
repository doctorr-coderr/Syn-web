import { userRoles } from "../db/schema";

export type Role = (typeof userRoles)[number];

export const ACTIONS = [
  "team.view",
  "team.invite",
  "team.change_role",
  "team.deactivate",
  "donor.view",
  "donor.edit",
  "donor.export",
  "campaign.view",
  "campaign.edit",
  "gift.view",
  "gift.record_offline",
  "gift.refund",
  "report.view",
  "settings.edit",
  "billing.manage",
] as const;

export type Action = (typeof ACTIONS)[number];

// One place that says who may do what. Deny by default: an action that is not
// listed for a role is refused. Add new actions here when a new phase needs them.
const ROLE_ACTIONS: Record<Role, readonly Action[]> = {
  admin: ACTIONS,
  finance: [
    "donor.view", "donor.export",
    "campaign.view",
    "gift.view", "gift.record_offline", "gift.refund",
    "report.view",
  ],
  fundraiser: [
    "donor.view", "donor.edit",
    "campaign.view", "campaign.edit",
    "gift.view", "gift.record_offline",
    "report.view",
  ],
  viewer: ["donor.view", "campaign.view", "gift.view", "report.view"],
};

export function can(role: string, action: Action): boolean {
  const allowed = (ROLE_ACTIONS as Record<string, readonly Action[] | undefined>)[role];
  return !!allowed && allowed.includes(action);
}

export type Actor = { role: string; status: string } | null | undefined;

export class PermissionError extends Error {
  constructor(public code: "unauthorized" | "forbidden", message: string) {
    super(message);
    this.name = "PermissionError";
  }
}

/** Use at the top of every route handler and page: throws unless the user may do `action`. */
export function assertCan(user: Actor, action: Action): void {
  if (!user || user.status !== "active") throw new PermissionError("unauthorized", "Sign in to continue");
  if (!can(user.role, action)) throw new PermissionError("forbidden", "You do not have permission to do this");
}
