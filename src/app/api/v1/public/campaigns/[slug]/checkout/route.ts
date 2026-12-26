// POST /api/v1/public/campaigns/:slug/checkout  { amountCents, coverFees?, email? }  ->  { url }
// Public: no sign-in. Money is whole cents. The donor is sent to Stripe's own page to pay.
import { startPublicCheckout } from "@/server/gifts/online";
import { withErrorHandling } from "@/server/http/handler";
import { readJson } from "@/server/http/parse";

type Ctx = { params: Promise<{ slug: string }> };

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const { slug } = await ctx.params;
  const { url, giftId } = await startPublicCheckout(slug, await readJson(req));
  return Response.json({ url, giftId }, { status: 201 });
});
