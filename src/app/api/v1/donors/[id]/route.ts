// GET   /api/v1/donors/:id   one donor (donor.view)
// PATCH /api/v1/donors/:id   change a donor, including tags and consent (donor.edit)
// Another organisation's donor is answered "not found" (404), never 403.
import { requirePermission } from "@/server/auth/require";
import { getDonor, updateDonor } from "@/server/crm/donors";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { perRequest } from "@/server/http/per-request";
import { readJson } from "@/server/http/parse";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest(withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("donor.view");
  const id = parseId((await ctx.params).id, "Donor");
  return Response.json({ donor: await getDonor(user.organizationId, id) });
}));

export const PATCH = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("donor.edit");
  const id = parseId((await ctx.params).id, "Donor");
  return Response.json({ donor: await updateDonor(user.organizationId, id, await readJson(req)) });
});
