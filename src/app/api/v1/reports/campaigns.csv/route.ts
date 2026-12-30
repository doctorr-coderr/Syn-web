// GET /api/v1/reports/campaigns.csv   the campaigns report as a CSV download (same filters as the JSON version)
import { makeReportGet } from "@/server/reports/route-handler";

export const GET = makeReportGet("campaigns", true);
