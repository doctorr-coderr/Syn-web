// GET /api/v1/audit.csv?action=&entityType=&actorId=&from=&to=   the audit trail as a CSV download (audit.view, admin only).
// At most 50,000 entries; x-report-truncated says when there were more.
import { requirePermission } from "@/server/auth/require";
import { auditCsv } from "@/server/audit/csv";
import { auditForExport } from "@/server/audit/queries";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";

export const GET = perRequest(withErrorHandling(async (req) => {
  const user = await requirePermission("audit.view");
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const { entries, total, truncated } = await auditForExport(user.organizationId, params);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(auditCsv(entries), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="syn-audit-${day}${truncated ? "-first-50000" : ""}.csv"`,
      "x-report-total-rows": String(total),
      "x-report-truncated": String(truncated),
      "cache-control": "private, no-store",
    },
  });
}));
