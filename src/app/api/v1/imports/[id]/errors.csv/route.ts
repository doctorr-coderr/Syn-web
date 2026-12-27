// GET /api/v1/imports/:id/errors.csv   the rows that had problems (the first 100), to fix and upload again (import.run)
import { requirePermission } from "@/server/auth/require";
import { toCsv } from "@/server/csv/format";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { perRequest } from "@/server/http/per-request";
import { getImport } from "@/server/importer";
import type { ProblemRow } from "@/server/importer";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest(withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("import.run");
  const row = await getImport(user.organizationId, parseId((await ctx.params).id, "Import"));
  const problems = (row.errors as ProblemRow[] | null) ?? [];
  const body = toCsv(["row", "field", "problem"], problems.map((p) => [p.row, p.field, p.message]));
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="import-problems.csv"', "cache-control": "no-store" },
  });
}));
