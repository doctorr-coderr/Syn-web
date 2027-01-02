// GET   /api/v1/org   the organisation's legal details (settings.edit)
// PATCH /api/v1/org   change legalName, address, taxId (settings.edit); an empty text clears a field.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";
import { getOrgDetails, updateOrgDetails } from "@/server/org/details";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("settings.edit");
  return Response.json({ organization: await getOrgDetails(user.organizationId) });
}));

export const PATCH = withErrorHandling(async (req) => {
  const user = await requirePermission("settings.edit");
  return Response.json({ organization: await updateOrgDetails(user.organizationId, await readJson(req), user.id) });
});
