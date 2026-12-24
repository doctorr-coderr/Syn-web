// GET   /api/v1/campaigns/:id   one campaign (campaign.view)
// PATCH /api/v1/campaigns/:id   change it (campaign.edit)
// Another organisation's campaign is answered "not found" (404), never 403.
import { requirePermission } from "@/server/auth/require";
import { refreshPublicPage } from "@/server/campaigns/cache";
import { getCampaign, updateCampaign } from "@/server/campaigns/campaigns";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { perRequest } from "@/server/http/per-request";
import { readJson } from "@/server/http/parse";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest(withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("campaign.view");
  const id = parseId((await ctx.params).id, "Campaign");
  return Response.json({ campaign: await getCampaign(user.organizationId, id) });
}));

export const PATCH = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("campaign.edit");
  const id = parseId((await ctx.params).id, "Campaign");
  const { campaign, previousSlug } = await updateCampaign(user.organizationId, id, (await readJson(req)));
  refreshPublicPage(campaign.slug, previousSlug);
  return Response.json({ campaign });
});
