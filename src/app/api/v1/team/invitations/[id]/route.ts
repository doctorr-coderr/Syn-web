// DELETE /api/v1/team/invitations/:id: revoke a pending invitation.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { revokeInvitation } from "@/server/team/invitations";

type Ctx = { params: Promise<{ id: string }> };

export const DELETE = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("team.invite");
  await revokeInvitation(user.organizationId, parseId((await ctx.params).id, "Invitation"), user.id);
  return new Response(null, { status: 204 });
});
