// GET  /api/v1/campaigns   list this organisation's campaigns (campaign.view)
// POST /api/v1/campaigns   create a draft (campaign.edit)
import { requirePermission } from "@/server/auth/require";
import { refreshPublicPage } from "@/server/campaigns/cache";
import { createCampaign, listCampaigns } from "@/server/campaigns/campaigns";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";
import { readJson } from "@/server/http/parse";

export const GET = perRequest(withErrorHandling(async () => {
  const user = await requirePermission("campaign.view");
  return Response.json({ campaigns: await listCampaigns(user.organizationId) });
}));

export const POST = withErrorHandling(async (req) => {
  const user = await requirePermission("campaign.edit");
  const campaign = await createCampaign(user.organizationId, (await readJson(req)));
  refreshPublicPage(campaign.slug); // in case someone already opened this address and got a cached 404
  return Response.json({ campaign }, { status: 201 });
});
