// GET  /api/v1/org/api-keys   list keys (api_key.manage, Plus)
// POST /api/v1/org/api-keys   { name, scopes } create a key (api_key.manage, Plus). The full key is in this answer ONCE.
import { requirePermission } from "@/server/auth/require";
import { createApiKey, listApiKeys } from "@/server/apikeys/keys";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("api_key.manage");
  return Response.json({ keys: await listApiKeys(user.organizationId) }, { headers: { "cache-control": "private, no-store" } });
}));

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("api_key.manage");
  const { key, apiKey } = await createApiKey(user.organizationId, user.id, await readJson(req));
  return Response.json({ key, apiKey }, { status: 201, headers: { "cache-control": "private, no-store" } });
});
