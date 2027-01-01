// PATCH /api/v1/team/members/:id  { role }
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { readJson } from "@/server/http/parse";
import { changeRole } from "@/server/team/members";
import { changeRoleSchema } from "@/server/team/schemas";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("team.change_role");
  const userId = parseId((await ctx.params).id, "Team member");
  const { role } = changeRoleSchema.parse(await readJson(req));
  const member = await changeRole({ organizationId: user.organizationId, userId, role, actorId: user.id });
  return Response.json({ member });
});
