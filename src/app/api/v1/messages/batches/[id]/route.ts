// GET /api/v1/messages/batches/:id   counts and the recipients that failed or were skipped (message.send)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { perRequest } from "@/server/http/per-request";
import { getBatchDetail } from "@/server/messaging/send";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest<Ctx>(withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("message.send");
  return Response.json(await getBatchDetail(user.organizationId, parseId((await ctx.params).id, "Message")));
}));
