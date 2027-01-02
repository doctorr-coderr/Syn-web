import { userRoles } from "../db/schema";
import { ForbiddenError, UnauthorizedError } from "../http/errors";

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
  "gift.edit_offline", // edit or void an offline gift (admin, finance)
  "gift.refund",
  "receipt.issue", // issue, resend or reissue a receipt (admin, finance)
  "audit.view", // read the organisation's audit trail (admin)
  "report.view",
  "import.run", // upload, run and undo a CSV import (admin, finance)
  "recurring.manage", // cancel a donor's recurring gift (admin, finance)
  "domain.manage", // add, verify and remove the custom domain (admin)
  "api_key.manage", // create and revoke API keys (admin)
  "message.send", // write and send messages to donors (admin, fundraiser)
  "event.manage", // create, publish and cancel events, see the guest list (admin, fundraiser)
  "event.checkin", // check guests in at the door (admin, fundraiser, finance)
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
    "gift.view", "gift.record_offline", "gift.edit_offline", "gift.refund",
    "receipt.issue",
    "import.run",
    "recurring.manage",
    "event.checkin",
    "report.view",
  ],
  fundraiser: [
    "donor.view", "donor.edit",
    "campaign.view", "campaign.edit",
    "gift.view", "gift.record_offline",
    "message.send", "event.manage", "event.checkin",
    "report.view",
  ],
  viewer: ["donor.view", "campaign.view", "gift.view", "report.view"],
};

export function can(role: string, action: Action): boolean {
  const allowed = (ROLE_ACTIONS as Record<string, readonly Action[] | undefined>)[role];
  return !!allowed && allowed.includes(action);
}

export type Actor = { role: string; status: string } | null | undefined;

/** Use at the top of every route handler and page: throws unless the user may do `action`. */
export function assertCan(user: Actor, action: Action): void {
  if (!user || user.status !== "active") throw new UnauthorizedError("Sign in to continue");
  if (!can(user.role, action)) throw new ForbiddenError();
}
