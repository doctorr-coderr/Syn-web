// POST /api/v1/imports/:id/undo   void the imported gifts and remove donors the import created that have no gifts (import.run)
import { refreshPublicPage } from "@/server/campaigns/cache";
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { undoImport } from "@/server/importer";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("import.run");
  const { slugs, ...result } = await undoImport(user.organizationId, { userId: user.id }, parseId((await ctx.params).id, "Import"));
  refreshPublicPage(...slugs);
  return Response.json(result);
});
