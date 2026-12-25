// GET /api/v1/public/gifts/:id/status  ->  { status }
// For the thank-you page. Answers ONLY the status text of one gift (through the database function
// public_gift_status), and 404 for an unknown id. Nothing else about a gift is ever revealed.
import { getPublicGiftStatus } from "@/server/gifts/online";
import { withErrorHandling } from "@/server/http/handler";
import { perRequest } from "@/server/http/per-request";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest(
  withErrorHandling<Ctx>(async (_req, ctx) => {
    const { id } = await ctx.params;
    const status = await getPublicGiftStatus(id);
    return Response.json({ status }, { headers: { "cache-control": "no-store" } });
  }),
);
