// GET /api/v1/audit?entityType=&entityId=&action=&page=   this organisation's audit trail (audit.view, admin only)
import { requirePermission } from "@/server/auth/require";
import { listAudit } from "@/server/audit/queries";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";

export const GET = perRequest(withErrorHandling(async (req) => {
  const user = await requirePermission("audit.view");
  const params = Object.fromEntries(new URL(req.url).searchParams);
  return Response.json(await listAudit(user.organizationId, params));
}));
