// GET /api/v1/open/donors/:id   donors:read. Another organisation's donor, or an id that does not exist, is a 404.
import { openRoute } from "@/server/apikeys/guard";
import { perRequest } from "@/server/http/per-request";
import { getDonorHandler } from "@/server/apikeys/open-handlers";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest(openRoute<Ctx>("donors:read", getDonorHandler));
