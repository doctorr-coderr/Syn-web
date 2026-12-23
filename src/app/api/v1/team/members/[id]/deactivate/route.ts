// POST /api/v1/team/members/:id/deactivate: ends all their sessions as well.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { deactivateUser } from "@/server/team/members";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("team.deactivate");
  const userId = parseId((await ctx.params).id, "Team member");
  const member = await deactivateUser({ organizationId: user.organizationId, actorId: user.id, userId });
  return Response.json({ member });
});
