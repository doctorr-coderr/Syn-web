// The "Receipt" box on a gift's detail page. TRACK A's page renders it as <ReceiptPanel giftId canIssue />;
// it loads its own data, so the page does not need to know anything about receipts.
import { Suspense } from "react";
import { requirePageUser } from "@/server/auth/page";
import { getReceiptPanelData } from "@/server/receipts/receipts";
import { prettyDate, RECEIPT_TEXT } from "@/server/receipts/text";
import ReceiptActions from "./ReceiptActions";

export type ReceiptPanelProps = {
  giftId: string;
  /** True when the signed-in user has the receipt.issue permission (admin, finance). */
  canIssue: boolean;
};

const EMAIL_STATUS_TEXT = {
  pending: "Email not sent yet",
  sent: "Emailed",
  failed: "Email failed",
  no_email: "No email address for this donor",
} as const;

async function ReceiptPanelContent({ giftId, canIssue }: ReceiptPanelProps) {
  const user = await requirePageUser("gift.view");
  const data = await getReceiptPanelData(user.organizationId, giftId);
  if (!data) return null; // the gift page itself answers "not found"

  const [latest, ...older] = data.receipts;
  const download = (version?: number) => `/api/v1/gifts/${giftId}/receipt${version ? `?version=${version}` : ""}`;

  return (
    <section aria-labelledby="receipt-heading" className="flex max-w-xl flex-col gap-3 rounded-lg border border-lavender p-5">
      <h2 id="receipt-heading" className="text-lg font-semibold text-navy">Receipt</h2>

      {!latest ? (
        data.receiptable ? (
          <>
            <p>{RECEIPT_TEXT.noReceiptYet}.</p>
            {canIssue && <ReceiptActions giftId={giftId} mode="issue" />}
          </>
        ) : (
          <p className="text-gray-600">{RECEIPT_TEXT.notReceiptable}.</p>
        )
      ) : (
        <>
          <p>
            <span className="font-semibold">{latest.numberText}</span>
            {latest.version > 1 && <span> (version {latest.version})</span>}
            <span className="text-gray-600"> · issued {prettyDate(latest.issuedAt.toISOString())}</span>
          </p>
          <p className="text-sm text-gray-600">{EMAIL_STATUS_TEXT[latest.emailStatus]}</p>
          <p>
            <a href={download()} className="text-brand underline">Download PDF</a>
          </p>
          {canIssue && data.receiptable && <ReceiptActions giftId={giftId} mode="manage" />}
          {older.length > 0 && (
            <div className="flex flex-col gap-1 text-sm">
              <h3 className="font-semibold text-navy">Earlier versions</h3>
              <ul className="flex flex-col gap-1">
                {older.map((r) => (
                  <li key={r.id}>
                    {r.numberText}, version {r.version} · {prettyDate(r.issuedAt.toISOString())} ·{" "}
                    <a href={download(r.version)} className="text-brand underline">Download PDF</a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export default function ReceiptPanel(props: ReceiptPanelProps) {
  return (
    <Suspense fallback={<p className="text-gray-500">Loading receipt...</p>}>
      <ReceiptPanelContent {...props} />
    </Suspense>
  );
}
