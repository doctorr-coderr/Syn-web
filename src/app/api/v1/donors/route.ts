// GET  /api/v1/donors?q=&tag=&page=&pageSize=   list and search (donor.view)
// POST /api/v1/donors                           add a donor (donor.edit)
import { requirePermission } from "@/server/auth/require";
import { createDonor, listDonors } from "@/server/crm/donors";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";
import { readJson } from "@/server/http/parse";

export const GET = perRequest(withErrorHandling(async (req) => {
  const user = await requirePermission("donor.view");
  const params = Object.fromEntries(new URL(req.url).searchParams);
  return Response.json(await listDonors(user.organizationId, params));
}));

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("donor.edit");
  const donor = await createDonor(user.organizationId, await readJson(req));
  return Response.json({ donor }, { status: 201 });
});
