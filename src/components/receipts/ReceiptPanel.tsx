// The "Receipt" box on a gift's detail page. TRACK A's page already renders it; TRACK B fills it in
// (receipt number and date, download, resend, correct). Until then it shows nothing.
export type ReceiptPanelProps = {
  giftId: string;
  /** True when the signed-in user has the receipt.issue permission (admin, finance). */
  canIssue: boolean;
};

export default function ReceiptPanel({ giftId, canIssue }: ReceiptPanelProps) {
  void giftId;
  void canIssue;
  return null;
}
