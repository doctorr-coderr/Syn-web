// GET    /api/v1/messages/templates/:id   one template
// PATCH  /api/v1/messages/templates/:id   { name, subject, body } change it (Plus)
// DELETE /api/v1/messages/templates/:id   delete it (past messages keep their own copy of the text)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";
import { deleteTemplate, getTemplate, updateTemplate } from "@/server/messaging/templates";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest<Ctx>(withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("message.send");
  return Response.json({ template: await getTemplate(user.organizationId, parseId((await ctx.params).id, "Template")) });
}));

export const PATCH = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("message.send");
  return Response.json({ template: await updateTemplate(user.organizationId, { userId: user.id }, parseId((await ctx.params).id, "Template"), await readJson(req)) });
});

export const DELETE = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("message.send");
  await deleteTemplate(user.organizationId, { userId: user.id }, parseId((await ctx.params).id, "Template"));
  return Response.json({ deleted: true });
});
