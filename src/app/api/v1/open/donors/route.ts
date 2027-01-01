// The donor API (Bearer key, Plus). See src/server/apikeys/guard.ts for the order of checks.
// GET  /api/v1/open/donors?q=&page=&pageSize=   donors:read
// POST /api/v1/open/donors  { name, email?, phone?, tags? }   donors:write. Creates, or fills in the donor with the same
//      email without overwriting anything already stored. 201 when created, 200 when an existing donor was matched.
import { openRoute } from "@/server/apikeys/guard";
import { perRequest } from "@/server/http/per-request";
import { createDonorHandler, listDonorsHandler } from "@/server/apikeys/open-handlers";

export const GET = perRequest(openRoute("donors:read", listDonorsHandler));
export const POST = openRoute("donors:write", createDonorHandler);
