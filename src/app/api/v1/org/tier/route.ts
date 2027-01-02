// GET /api/v1/org/tier    the organisation's plan (billing.manage)
// PUT /api/v1/org/tier    { tier: "free" | "plus" } switch plan (billing.manage). Audited as tier.changed.
// Syn does not bill organisations in this project: the switch is immediate.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";
import { refreshOrgPublicPages } from "@/server/campaigns/cache-org";
import { getTier } from "@/server/tiers/features";
import { changeTier } from "@/server/tiers/plan";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("billing.manage");
  return Response.json({ tier: await getTier(user.organizationId) });
}));

export const PUT = withErrorHandling(async (req) => {
  const user = await requirePermission("billing.manage");
  const result = await changeTier(user.organizationId, user.id, await readJson(req));
  await refreshOrgPublicPages(user.organizationId); // the public pages show or hide "monthly" at once
  return Response.json(result);
});
