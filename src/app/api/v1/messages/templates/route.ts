// GET  /api/v1/messages/templates   the organisation's saved templates (message.send)
// POST /api/v1/messages/templates   { name, subject, body } save a new one (Plus)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";
import { createTemplate, listTemplates } from "@/server/messaging/templates";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("message.send");
  return Response.json({ templates: await listTemplates(user.organizationId) });
}));

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("message.send");
  return Response.json({ template: await createTemplate(user.organizationId, { userId: user.id }, await readJson(req)) }, { status: 201 });
});
