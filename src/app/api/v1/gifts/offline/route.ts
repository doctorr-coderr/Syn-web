// POST /api/v1/gifts/offline   record a gift that arrived outside Syn (gift.record_offline)
import { refreshPublicPage } from "@/server/campaigns/cache";
import { requirePermission } from "@/server/auth/require";
import { recordOfflineGift } from "@/server/gifts/offline";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("gift.record_offline");
  const { gift, donorCreated, slugs } = await recordOfflineGift(user.organizationId, { userId: user.id }, await readJson(req));
  refreshPublicPage(...slugs); // the campaign's raised total changed
  return Response.json({ gift, donorCreated }, { status: 201 });
});
