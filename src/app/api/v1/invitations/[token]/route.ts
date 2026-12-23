// GET /api/v1/invitations/:token: public. What the accept page shows before a password is chosen.
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";
import { previewInvitation } from "@/server/team/invitations";

type Ctx = { params: Promise<{ token: string }> };

export const GET = perRequest(withErrorHandling<Ctx>(async (_req, ctx) => {
  const { token } = await ctx.params;
  return Response.json(await previewInvitation(token));
}));
