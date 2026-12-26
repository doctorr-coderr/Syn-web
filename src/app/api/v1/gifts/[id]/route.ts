// GET   /api/v1/gifts/:id   one gift (gift.view)
// PATCH /api/v1/gifts/:id   edit an offline gift, body { ...fields, reason } (gift.edit_offline)
// Another organisation's gift is answered "not found" (404), never 403.
import { refreshPublicPage } from "@/server/campaigns/cache";
import { requirePermission } from "@/server/auth/require";
import { editOfflineGift } from "@/server/gifts/offline";
import { getGift } from "@/server/gifts/queries";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";
import { InvalidError } from "@/server/http/errors";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest(withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("gift.view");
  return Response.json({ gift: await getGift(user.organizationId, parseId((await ctx.params).id, "Gift")) });
}));

export const PATCH = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("gift.edit_offline");
  const id = parseId((await ctx.params).id, "Gift");
  const body = await readJson(req);
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new InvalidError("The request body must be an object");
  const { reason, ...patch } = body as Record<string, unknown>;
  const { gift, slugs } = await editOfflineGift(user.organizationId, { userId: user.id }, id, patch, reason);
  refreshPublicPage(...slugs);
  return Response.json({ gift });
});
