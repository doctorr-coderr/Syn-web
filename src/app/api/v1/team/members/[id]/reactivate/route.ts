// POST /api/v1/team/members/:id/reactivate
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { reactivateUser } from "@/server/team/members";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("team.deactivate");
  const userId = parseId((await ctx.params).id, "Team member");
  const member = await reactivateUser({ organizationId: user.organizationId, userId, actorId: user.id });
  return Response.json({ member });
});
