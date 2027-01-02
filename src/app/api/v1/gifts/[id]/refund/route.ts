// POST /api/v1/gifts/:id/refund   body { reason }   ask Stripe to refund an online gift in full (gift.refund)
// The gift shows as refunded only when Stripe confirms, through the charge.refunded webhook.
import { requirePermission } from "@/server/auth/require";
import { requestRefund } from "@/server/gifts/refund";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { readJson } from "@/server/http/parse";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("gift.refund");
  const id = parseId((await ctx.params).id, "Gift");
  const body = (await readJson(req)) as { reason?: unknown } | null;
  await requestRefund(user.organizationId, { userId: user.id }, id, body?.reason);
  return Response.json({ requested: true }, { status: 202 });
});
