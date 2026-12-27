// POST /api/v1/imports/:id/preview   body { text, mapping }: the same file with new column choices. Saves nothing.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { readImportBody } from "@/server/importer/body";
import { repreviewImport } from "@/server/importer";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("import.run");
  const id = parseId((await ctx.params).id, "Import");
  return Response.json(await repreviewImport(user.organizationId, id, await readImportBody(req)));
});
