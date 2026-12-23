// GET  /api/v1/team/invitations: pending invitations.
// POST /api/v1/team/invitations  { email, role }: creates one, emails the link, and returns it.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";
import { readJson } from "@/server/http/parse";
import { inviteMember } from "@/server/team/invite";
import { listPendingInvitations } from "@/server/team/invitations";
import { inviteSchema } from "@/server/team/schemas";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("team.view");
  return Response.json({ invitations: await listPendingInvitations(user.organizationId) });
}));

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("team.invite");
  const input = inviteSchema.parse(await readJson(req));
  const result = await inviteMember({ organizationId: user.organizationId, invitedBy: user.id, ...input });
  return Response.json(result, { status: 201 });
});
