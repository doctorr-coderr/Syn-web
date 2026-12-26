// What the receipt buttons do (POST /api/v1/gifts/:id/receipt) and the PDF download, kept out of the route
// files so they can be tested without a browser session. The route checks the permission first.
import { z } from "zod";
import { AppError, ConflictError, NotFoundError } from "../http/errors";
import { renderReceiptPdf } from "./pdf";
import { getReceiptsForGift, issueReceipt, reissueReceipt, type ReceiptView } from "./receipts";
import { receiptFilename, sendReceiptEmail } from "./send";
import { RECEIPT_TEXT } from "./text";

export const receiptActionSchema = z.object({
  action: z.enum(["issue", "resend", "reissue"]),
  reason: z.string().max(500).optional(),
});

export type ReceiptSummary = {
  id: string; number: string; version: number; issuedAt: Date;
  emailStatus: ReceiptView["emailStatus"]; emailSentAt: Date | null;
};
const summary = (r: ReceiptView): ReceiptSummary => ({
  id: r.id, number: r.numberText, version: r.version, issuedAt: r.issuedAt, emailStatus: r.emailStatus, emailSentAt: r.emailSentAt,
});

/** Issue and correct also email the new version, but a mail problem never undoes the receipt: the status says "failed". */
async function sendQuietly(orgId: string, giftId: string, version: number): Promise<ReceiptView | null> {
  try {
    return await sendReceiptEmail(orgId, giftId, version);
  } catch {
    return null; // sendReceiptEmail already recorded "failed" or "no_email"
  }
}

export async function runReceiptAction(orgId: string, actorUserId: string, giftId: string, rawBody: unknown): Promise<ReceiptSummary> {
  const { action, reason } = receiptActionSchema.parse(rawBody);

  if (action === "issue") {
    const { receipt, created } = await issueReceipt(orgId, giftId, actorUserId);
    if (!created) return summary(receipt); // asking again returns the existing receipt, nothing is sent again
    const sent = await sendQuietly(orgId, giftId, receipt.version);
    return summary(sent ?? (await getReceiptsForGift(orgId, giftId))[0]);
  }

  if (action === "reissue") {
    const receipt = await reissueReceipt(orgId, giftId, actorUserId, reason ?? "");
    const sent = await sendQuietly(orgId, giftId, receipt.version);
    return summary(sent ?? (await getReceiptsForGift(orgId, giftId))[0]);
  }

  // resend: the person asked for exactly this, so a failure is reported to them.
  try {
    return summary(await sendReceiptEmail(orgId, giftId));
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new ConflictError("The email could not be sent. Try again in a few minutes");
  }
}

/** The PDF of one version (the latest by default) as an HTTP response. */
export async function receiptPdfResponse(orgId: string, giftId: string, version?: number): Promise<Response> {
  const all = await getReceiptsForGift(orgId, giftId);
  const receipt = version ? all.find((r) => r.version === version) : all[0];
  if (!receipt) throw new NotFoundError(version ? "That receipt version was not found" : RECEIPT_TEXT.noReceiptYet);
  const pdf = await renderReceiptPdf(receipt.content);
  return new Response(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${receiptFilename(receipt.numberText, receipt.version)}"`,
      "cache-control": "private, no-store",
    },
  });
}
