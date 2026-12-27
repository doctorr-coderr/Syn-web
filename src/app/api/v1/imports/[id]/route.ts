// GET /api/v1/imports/:id   one import: its counts and the first problems (import.run)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { perRequest } from "@/server/http/per-request";
import { getImport } from "@/server/importer";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest(withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("import.run");
  return Response.json({ import: await getImport(user.organizationId, parseId((await ctx.params).id, "Import")) });
}));
