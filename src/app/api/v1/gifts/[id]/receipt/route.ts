// GET  /api/v1/gifts/:id/receipt[?version=N]   the receipt as a PDF (gift.view)
// POST /api/v1/gifts/:id/receipt               { action: "issue" | "resend" | "reissue", reason? } (receipt.issue)
// Another organisation's gift is answered "not found" (404), never 403.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { parseId } from "@/server/http/ids";
import { InvalidError } from "@/server/http/errors";
import { readJson } from "@/server/http/parse";
import { perRequest } from "@/server/http/per-request";
import { receiptPdfResponse, runReceiptAction } from "@/server/receipts/actions";

type Ctx = { params: Promise<{ id: string }> };

export const GET = perRequest(withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("gift.view");
  const giftId = parseId((await ctx.params).id, "Gift");
  const raw = new URL(req.url).searchParams.get("version");
  let version: number | undefined;
  if (raw !== null) {
    version = Number(raw);
    if (!Number.isInteger(version) || version < 1) throw new InvalidError("The version must be a whole number from 1");
  }
  return receiptPdfResponse(user.organizationId, giftId, version);
}));

export const POST = withErrorHandling<Ctx>(async (req, ctx) => {
  const user = await requirePermission("receipt.issue");
  const giftId = parseId((await ctx.params).id, "Gift");
  const receipt = await runReceiptAction(user.organizationId, user.id, giftId, await readJson(req));
  return Response.json({ receipt });
});
