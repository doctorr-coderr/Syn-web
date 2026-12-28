// GET /api/v1/dashboard?range=30d (or 90d, year, all): the dashboard numbers (report.view)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";
import { getDashboard } from "@/server/reports/queries";

export const GET = perRequest(withErrorHandling(async (req) => {
  const user = await requirePermission("report.view");
  const range = new URL(req.url).searchParams.get("range") ?? undefined;
  return Response.json(await getDashboard(user.organizationId, range));
}));
