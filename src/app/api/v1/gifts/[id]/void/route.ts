// POST /api/v1/gifts/:id/void   body { reason }   void an offline gift (gift.edit_offline)
// The gift stays in the table and leaves every total. Online gifts are refunded instead (Phase 7).
import { refreshPublicPage } from "@/server/campaigns/cache";
import { requirePermission } from "@/server/auth/require";
import { voidOfflineGift } from "@/server/gifts/offline";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { readJson } from "@/server/http/parse";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("gift.edit_offline");
  const id = parseId((await ctx.params).id, "Gift");
  const body = (await readJson(req)) as { reason?: unknown } | null;
  const { gift, slugs } = await voidOfflineGift(user.organizationId, { userId: user.id }, id, body?.reason);
  refreshPublicPage(...slugs);
  return Response.json({ gift });
});
