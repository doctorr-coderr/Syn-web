// Emailing a receipt: render the PDF from the stored content, attach it, send, and record the outcome.
import { sendEmail } from "../adapters/email";
import { ConflictError, NotFoundError } from "../http/errors";
import { getCurrentDonorEmail, getReceiptsForGift, setReceiptEmailStatus, type ReceiptView } from "./receipts";
import { renderReceiptPdf } from "./pdf";
import { EMAIL_TEXT, RECEIPT_TEXT } from "./text";

export const receiptFilename = (numberText: string, version: number) =>
  `receipt-${numberText}${version > 1 ? `-v${version}` : ""}.pdf`;

/**
 * Email one receipt (the latest version unless one is named). On success email_status becomes "sent";
 * on a send failure it becomes "failed" and the error goes up (the worker retries). A donor with no email
 * address gives "no_email" and a clear error.
 */
export async function sendReceiptEmail(orgId: string, giftId: string, version?: number): Promise<ReceiptView> {
  const all = await getReceiptsForGift(orgId, giftId);
  const receipt = version ? all.find((r) => r.version === version) : all[0];
  if (!receipt) throw new NotFoundError(RECEIPT_TEXT.noReceiptYet);

  const c = receipt.content;
  const to = (await getCurrentDonorEmail(orgId, giftId)) ?? c.donor.email;
  if (!to) {
    await setReceiptEmailStatus(orgId, receipt.id, "no_email");
    throw new ConflictError(RECEIPT_TEXT.noDonorEmail);
  }

  try {
    const pdf = await renderReceiptPdf(c);
    await sendEmail({
      to,
      subject: EMAIL_TEXT.subject(c.organization.legalName, c.receiptNumber),
      text: EMAIL_TEXT.body({
        donorName: c.donor.name, orgName: c.organization.legalName, numberText: c.receiptNumber, amountCents: c.gift.amountCents,
      }),
      attachments: [{ filename: receiptFilename(c.receiptNumber, c.version), content: pdf, contentType: "application/pdf" }],
    });
  } catch (e) {
    await setReceiptEmailStatus(orgId, receipt.id, "failed");
    throw e;
  }
  await setReceiptEmailStatus(orgId, receipt.id, "sent");
  return { ...receipt, emailStatus: "sent", emailSentAt: new Date() };
}
