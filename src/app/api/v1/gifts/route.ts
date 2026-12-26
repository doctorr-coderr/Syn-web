// GET /api/v1/gifts?source=&status=&campaignId=&donorId=&from=&to=&page=   list gifts (gift.view)
import { requirePermission } from "@/server/auth/require";
import { listGifts } from "@/server/gifts/queries";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";

export const GET = perRequest(withErrorHandling(async (req) => {
  const user = await requirePermission("gift.view");
  const params = Object.fromEntries(new URL(req.url).searchParams);
  return Response.json(await listGifts(user.organizationId, params));
}));
