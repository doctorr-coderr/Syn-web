// GET  /api/v1/messages/batches   the history of sent messages (message.send)
// POST /api/v1/messages/batches   { channel?, templateId?, subject, body, audience } queue a send (Plus). Answers 202: sending is a background job.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";
import { triggerJobs } from "@/server/jobs/trigger";
import { listBatches, queueBatch } from "@/server/messaging/send";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("message.send");
  return Response.json({ batches: await listBatches(user.organizationId) });
}));

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("message.send");
  const batch = await queueBatch(user.organizationId, { userId: user.id }, await readJson(req));
  triggerJobs();
  return Response.json({ batch }, { status: 202 });
});
