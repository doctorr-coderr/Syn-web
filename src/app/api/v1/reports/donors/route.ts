// GET /api/v1/reports/donors   the donors report as JSON, or as a CSV download with ?format=csv (filters are query parameters)
import { makeReportGet } from "@/server/reports/route-handler";

export const GET = makeReportGet("donors", false);
