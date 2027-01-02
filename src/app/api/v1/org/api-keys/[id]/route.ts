// DELETE /api/v1/org/api-keys/:id   revoke a key at once (api_key.manage). Works on any plan.
import { requirePermission } from "@/server/auth/require";
import { revokeApiKey } from "@/server/apikeys/keys";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";

type Ctx = { params: Promise<{ id: string }> };

export const DELETE = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("api_key.manage");
  const key = await revokeApiKey(user.organizationId, user.id, parseId((await ctx.params).id, "API key"));
  return Response.json({ key });
});
