// POST /api/v1/public/unsubscribe/:token   turn email consent off for the donor behind the link. No sign-in.
// It is both the button on the confirm page and the one-click endpoint named in the List-Unsubscribe-Post header
// (RFC 8058), so mail apps can unsubscribe without opening a page. A bad token answers 404 and says nothing else.
import { withErrorHandling } from "@/server/http/handler";
import { NotFoundError } from "@/server/http/errors";
import { applyUnsubscribe } from "@/server/messaging/unsubscribe";

type Ctx = { params: Promise<{ token: string }> };

export const POST = withErrorHandling<Ctx>(async (_req, ctx) => {
  const result = await applyUnsubscribe((await ctx.params).token);
  if (!result) throw new NotFoundError("This unsubscribe link is not valid");
  return Response.json({ unsubscribed: true });
});
