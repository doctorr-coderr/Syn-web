// POST /api/v1/campaigns/:id/archive (campaign.edit)
import { requirePermission } from "@/server/auth/require";
import { refreshPublicPage } from "@/server/campaigns/cache";
import { archiveCampaign } from "@/server/campaigns/campaigns";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("campaign.edit");
  const id = parseId((await ctx.params).id, "Campaign");
  const campaign = await archiveCampaign(user.organizationId, id, user.id);
  refreshPublicPage(campaign.slug); // the public page changes on the very next visit
  return Response.json({ campaign });
});
