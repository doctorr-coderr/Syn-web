// GET /api/v1/reports/campaigns   the campaigns report as JSON, or as a CSV download with ?format=csv (filters are query parameters)
import { makeReportGet } from "@/server/reports/route-handler";

export const GET = makeReportGet("campaigns", false);
