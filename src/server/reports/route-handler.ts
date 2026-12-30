// The GET handlers behind /api/v1/reports/*. The route files only say which report and whether the address ends in .csv.
//
//   report.view   every role may read the reports on screen and download the gifts and campaigns CSV;
//   donor.export  is also needed for the donors CSV, because that file contains emails and phone numbers.
import { requirePermission } from "../auth/require";
import { withErrorHandling } from "../http/handler";
import { perRequest } from "../http/per-request";
import type { Action } from "../permissions";
import { campaignsCsv, donorsCsv, giftsCsv } from "./csv";
import { campaignsReport, donorsForExport, donorsReport, giftsForExport, giftsReport, EXPORT_ROW_LIMIT } from "./queries";
import { todayUtc } from "./dates";

export type ReportKind = "gifts" | "donors" | "campaigns";

/** The permissions a request needs, in the order they are checked. */
export function permissionsFor(kind: ReportKind, asCsv: boolean): Action[] {
  return kind === "donors" && asCsv ? ["report.view", "donor.export"] : ["report.view"];
}

export const wantsCsv = (params: Record<string, string>, forceCsv: boolean) => forceCsv || params.format === "csv";

function csvResponse(kind: ReportKind, csv: string, total: number, truncated: boolean): Response {
  const day = todayUtc();
  const name = `syn-${kind}-${day}${truncated ? `-first-${EXPORT_ROW_LIMIT}` : ""}.csv`;
  const headers: Record<string, string> = {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${name}"`,
    "cache-control": "private, no-store",
    "x-report-total-rows": String(total),
    "x-report-truncated": truncated ? "true" : "false",
  };
  return new Response(csv, { headers });
}

/** Builds the answer for one report (no permission check here: the route does that first). */
export async function buildReportResponse(orgId: string, kind: ReportKind, params: Record<string, string>, asCsv: boolean): Promise<Response> {
  if (kind === "gifts") {
    if (!asCsv) return Response.json(await giftsReport(orgId, params));
    const r = await giftsForExport(orgId, params);
    return csvResponse(kind, giftsCsv(r.rows), r.total, r.truncated);
  }
  if (kind === "donors") {
    if (!asCsv) return Response.json(await donorsReport(orgId, params));
    const r = await donorsForExport(orgId, params);
    return csvResponse(kind, donorsCsv(r.rows), r.total, r.truncated);
  }
  const r = await campaignsReport(orgId);
  return asCsv ? csvResponse(kind, campaignsCsv(r.rows), r.total, false) : Response.json(r);
}

export function makeReportGet(kind: ReportKind, forceCsv: boolean) {
  return perRequest(
    withErrorHandling(async (req) => {
      const params = Object.fromEntries(new URL(req.url).searchParams);
      const asCsv = wantsCsv(params, forceCsv);
      let user;
      for (const action of permissionsFor(kind, asCsv)) user = await requirePermission(action);
      return buildReportResponse(user!.organizationId, kind, params, asCsv);
    }),
  );
}
