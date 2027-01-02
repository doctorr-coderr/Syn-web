// GET    /api/v1/org/domain   the custom domain and the record to publish (domain.manage)
// POST   /api/v1/org/domain   body { hostname }   add it (Plus)
// DELETE /api/v1/org/domain   remove it
import { requirePermission } from "@/server/auth/require";
import { addDomain, getDomain, removeDomain } from "@/server/domains";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("domain.manage");
  return Response.json({ domain: await getDomain(user.organizationId) });
}));

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("domain.manage");
  const body = (await readJson(req)) as { hostname?: unknown } | null;
  return Response.json({ domain: await addDomain(user.organizationId, { userId: user.id }, body?.hostname) }, { status: 201 });
});

export const DELETE = withErrorHandling(async () => {
  const user = await requirePermission("domain.manage");
  await removeDomain(user.organizationId, { userId: user.id });
  return Response.json({ removed: true });
});
