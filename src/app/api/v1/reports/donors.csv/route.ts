// GET /api/v1/reports/donors.csv   the donors report as a CSV download (same filters as the JSON version)
import { makeReportGet } from "@/server/reports/route-handler";

export const GET = makeReportGet("donors", true);
