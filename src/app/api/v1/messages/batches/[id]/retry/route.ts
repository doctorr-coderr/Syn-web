// POST /api/v1/messages/batches/:id/retry   send again to the recipients that failed (Plus)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { triggerJobs } from "@/server/jobs/trigger";
import { retryFailed } from "@/server/messaging/send";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("message.send");
  const batch = await retryFailed(user.organizationId, { userId: user.id }, parseId((await ctx.params).id, "Message"));
  triggerJobs();
  return Response.json({ batch }, { status: 202 });
});
