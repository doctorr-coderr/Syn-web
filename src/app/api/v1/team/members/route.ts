// GET /api/v1/team/members: everyone in the signed-in user's organisation.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";
import { listMembers } from "@/server/team/members";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("team.view");
  return Response.json({ members: await listMembers(user.organizationId) });
}));
