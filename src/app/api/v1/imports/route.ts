// GET  /api/v1/imports   the organisation's imports, newest first (import.run)
// POST /api/v1/imports   body { kind: "donors" | "gifts", filename, text, mapping? }: upload a CSV and get a PREVIEW.
//                        Nothing is imported yet (the file text is not kept).
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";
import { readImportBody } from "@/server/importer/body";
import { listImports, previewImport } from "@/server/importer";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("import.run");
  return Response.json({ imports: await listImports(user.organizationId) });
}));

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("import.run");
  const preview = await previewImport(user.organizationId, { userId: user.id }, await readImportBody(req));
  return Response.json(preview, { status: 201 });
});
