// POST /api/v1/messages/audience   { channel?, audience } how many people would get it, and one sample (message.send)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";
import { previewAudience } from "@/server/messaging/send";

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("message.send");
  const body = (await readJson(req)) as { channel?: unknown; audience?: unknown } | null;
  return Response.json({ preview: await previewAudience(user.organizationId, body?.audience, body?.channel) });
});
