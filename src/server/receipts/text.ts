// ALL the words on a receipt and in the receipt email live in this one file, because the final wording
// needs client review (OD-03). Change text here and nowhere else.
import { formatCents } from "../../lib/money";

export const RECEIPT_TEXT = {
  title: "Donation receipt",
  correctedTag: (version: number) => `Corrected receipt, version ${version}`,
  organisationHeading: "Received by",
  donorHeading: "Received from",
  taxIdLabel: "Tax ID",
  anonymousDonor: "Anonymous donor",
  rows: {
    date: "Date of gift",
    campaign: "Campaign",
    method: "Payment method",
    amount: "Gift amount",
    totalPaid: "Total paid",
  },
  generalFund: "General giving",
  statement: "No goods or services were provided in exchange for this gift.",
  issuedOn: (date: string) => `Issued on ${date}`,
  onlineMethod: "Card (online)",
  // Errors people may see.
  missingDetails: "Add your organisation's legal name and tax ID in Settings",
  notReceiptable: "Receipts are issued only for gifts that succeeded",
  noReceiptYet: "This gift has no receipt yet",
  noDonorEmail: "This donor has no email address",
  reasonRequired: "Say why the receipt is being corrected (at least 3 characters)",
} as const;

const METHOD_LABELS: Record<string, string> = {
  cash: "Cash",
  cheque: "Cheque",
  zelle: "Zelle",
  bank_transfer: "Bank transfer",
  other: "Other",
};

export function methodLabel(source: string, method: string | null): string {
  if (source === "online") return RECEIPT_TEXT.onlineMethod;
  return (method && METHOD_LABELS[method]) || "Other";
}

export const money = formatCents;

/** "2026-03-14" -> "March 14, 2026". Fixed to UTC so the same date prints the same everywhere. */
export function prettyDate(isoDate: string): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

export const EMAIL_TEXT = {
  subject: (orgName: string, numberText: string) => `Your receipt ${numberText} from ${orgName}`,
  body: (p: { donorName: string; orgName: string; numberText: string; amountCents: number }) =>
    [
      `Hello ${p.donorName},`,
      "",
      `Thank you for your gift of ${formatCents(p.amountCents)} to ${p.orgName}.`,
      `Your receipt ${p.numberText} is attached as a PDF. Please keep it for your records.`,
      "",
      RECEIPT_TEXT.statement,
      "",
      p.orgName,
    ].join("\n"),
};
