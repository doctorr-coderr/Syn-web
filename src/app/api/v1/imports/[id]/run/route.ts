// POST /api/v1/imports/:id/run   body { text, mapping }: import the file, all rows or none (import.run)
import { refreshPublicPage } from "@/server/campaigns/cache";
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { readImportBody } from "@/server/importer/body";
import { runImport } from "@/server/importer";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("import.run");
  const id = parseId((await ctx.params).id, "Import");
  const { import: row, donorsCreated, slugs } = await runImport(user.organizationId, { userId: user.id }, id, await readImportBody(req));
  refreshPublicPage(...slugs); // campaign totals changed
  return Response.json({ import: row, donorsCreated });
});
