// POST /api/v1/subscriptions/:id/cancel   stop a recurring gift at Stripe (recurring.manage)
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { cancelSubscriptionAsStaff } from "@/server/subscriptions";

type Ctx = { params: Promise<{ id: string }> };

export const POST = withErrorHandling<Ctx>(async (_req, ctx) => {
  const user = await requirePermission("recurring.manage");
  const id = parseId((await ctx.params).id, "Recurring gift");
  const sub = await cancelSubscriptionAsStaff(user.organizationId, { userId: user.id }, id);
  return Response.json({ subscription: { id: sub.id, status: sub.status } });
});
