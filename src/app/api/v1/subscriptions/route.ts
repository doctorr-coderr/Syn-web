// GET /api/v1/subscriptions[?donorId=...]   the organisation's recurring gifts (gift.view)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";
import { listSubscriptions } from "@/server/subscriptions";

export const GET = perRequest(withErrorHandling(async (req) => {
  const user = await requirePermission("gift.view");
  const donorId = new URL(req.url).searchParams.get("donorId") ?? undefined;
  return Response.json({ subscriptions: await listSubscriptions(user.organizationId, { donorId }) });
}));
