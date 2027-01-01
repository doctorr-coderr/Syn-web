// GET /api/v1/open/gifts?from=&to=&donorId=&page=&pageSize=   gifts:read. Read only.
import { openRoute } from "@/server/apikeys/guard";
import { perRequest } from "@/server/http/per-request";
import { listGiftsHandler } from "@/server/apikeys/open-handlers";

export const GET = perRequest(openRoute("gifts:read", listGiftsHandler));
