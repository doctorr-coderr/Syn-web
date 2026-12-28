// GET /api/v1/reports/gifts.csv   the gifts report as a CSV download (same filters as the JSON version)
import { makeReportGet } from "@/server/reports/route-handler";

export const GET = makeReportGet("gifts", true);
