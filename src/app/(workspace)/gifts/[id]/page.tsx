import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import GiftActions from "@/components/gifts/GiftActions";
import RefundButton from "@/components/gifts/RefundButton";
import { hasRefundRequest } from "@/server/gifts/refund";
import SourceBadge from "@/components/gifts/SourceBadge";
import ReceiptPanel from "@/components/receipts/ReceiptPanel";
import { centsToInput, formatCents } from "@/lib/money";
import { requirePageUser } from "@/server/auth/page";
import { listAudit } from "@/server/audit/queries";
import { listCampaigns } from "@/server/campaigns/campaigns";
import { METHOD_LABELS } from "@/server/gifts/offline";
import { getGift } from "@/server/gifts/queries";
import { NotFoundError } from "@/server/http/errors";
import { parseId } from "@/server/http/ids";
import { can } from "@/server/permissions";

const ACTION_LABELS: Record<string, string> = {
  "gift.offline_recorded": "Recorded", "gift.offline_edited": "Edited", "gift.voided": "Voided", "gift.status_changed": "Status changed",
  "receipt.issued": "Receipt issued", "receipt.reissued": "Receipt corrected",
};

async function GiftDetail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser("gift.view");
  const { id: rawId } = await params;
  let gift;
  try {
    gift = await getGift(user.organizationId, parseId(rawId, "Gift"));
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const canEdit = can(user.role, "gift.edit_offline") && gift.source === "offline" && gift.status === "succeeded";
  const canRefund = can(user.role, "gift.refund") && gift.source === "online" && gift.status === "succeeded";
  const [refundAsked, campaigns, audit] = await Promise.all([
    gift.source === "online" && gift.status === "succeeded" ? hasRefundRequest(user.organizationId, gift.id) : Promise.resolve(false),
    canEdit ? listCampaigns(user.organizationId) : Promise.resolve([]),
    can(user.role, "audit.view") ? listAudit(user.organizationId, { entityType: "gift", entityId: gift.id, pageSize: 50 }) : Promise.resolve(null),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4 py-2 text-sm"><dt className="text-gray-500">{label}</dt><dd className="text-right text-foreground">{value}</dd></div>
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">{formatCents(gift.amountCents)}</h1>
        <SourceBadge source={gift.source} />
        {gift.status !== "succeeded" && <span className="rounded-full bg-lavender px-2 py-0.5 text-xs text-navy">{gift.status}</span>}
      </div>

      <dl className="flex max-w-xl flex-col divide-y divide-lavender rounded-lg border border-lavender px-4">
        {row("Donor", gift.donorId ? <Link href={`/donors/${gift.donorId}`} className="text-brand underline">{gift.donorName}</Link> : "Not recorded")}
        {row("Campaign", gift.campaignTitle ?? "None")}
        {row("Date", gift.date.toLocaleDateString("en-US", { timeZone: "UTC" }))}
        {gift.source === "offline" && row("Received by", gift.method ? METHOD_LABELS[gift.method as keyof typeof METHOD_LABELS] ?? gift.method : "")}
        {gift.note && row("Note", gift.note)}
        {gift.source === "online" && row("Donor paid", gift.chargeCents ? formatCents(gift.chargeCents) : "")}
        {gift.source === "online" && row("Platform fee (1%)", formatCents(gift.feePlatformCents))}
        {gift.source === "online" && row("Card processing fee", formatCents(gift.feeProcessingCents))}
        {gift.source === "offline" && row("Fees", "None (offline gift)")}
        {gift.status === "voided" && row("Voided", `${gift.voidedAt?.toLocaleDateString("en-US", { timeZone: "UTC" })}: ${gift.voidReason}`)}
      </dl>

      {canEdit && (
        <GiftActions
          key={`${gift.amountCents}-${gift.receivedOn}-${gift.method}-${gift.campaignId}-${gift.note}`}
          today={today}
          campaigns={campaigns.filter((c) => c.status !== "archived" || c.id === gift.campaignId).map((c) => ({ id: c.id, title: c.title }))}
          gift={{ id: gift.id, amountInput: centsToInput(gift.amountCents), receivedOn: gift.receivedOn ?? today, method: gift.method ?? "other", campaignId: gift.campaignId, note: gift.note ?? "" }}
        />
      )}

      {gift.source === "online" && gift.status === "succeeded" && refundAsked && (
        <p className="max-w-xl rounded-md bg-lavender px-3 py-2 text-sm text-navy" role="status">
          Refund requested. The gift shows as refunded as soon as Stripe confirms it (usually within a minute). Refresh this page to check.
        </p>
      )}
      {canRefund && !refundAsked && <RefundButton giftId={gift.id} amountLabel={formatCents(gift.chargeCents ?? gift.amountCents)} />}

      <ReceiptPanel giftId={gift.id} canIssue={can(user.role, "receipt.issue")} />

      {audit && (
        <section className="flex max-w-xl flex-col gap-3">
          <h2 className="text-lg font-semibold">History of this gift</h2>
          {audit.entries.length === 0 ? <p className="text-sm text-gray-500">No entries.</p> : (
            <ul className="flex flex-col divide-y divide-lavender rounded-lg border border-lavender">
              {audit.entries.map((a) => (
                <li key={a.id} className="flex flex-col gap-1 p-3 text-sm">
                  <div className="flex justify-between gap-3">
                    <span className="font-semibold text-navy">{ACTION_LABELS[a.action] ?? a.action}</span>
                    <span className="text-gray-500">{a.createdAt.toLocaleString("en-US", { timeZone: "UTC" })} UTC</span>
                  </div>
                  <span className="text-gray-500">by {a.actorEmail ?? "the system"}</span>
                  {a.reason && <span>Reason: {a.reason}</span>}
                  {a.before != null && a.after != null && <ChangeList before={a.before as Record<string, unknown>} after={a.after as Record<string, unknown>} />}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

/** Only the fields that actually changed, "before -> after". */
function ChangeList({ before, after }: { before: Record<string, unknown>; after: Record<string, unknown> }) {
  const changed = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]) && k !== "stripeEventId");
  if (changed.length === 0) return null;
  const show = (k: string, v: unknown) => (k === "amountCents" && typeof v === "number" ? formatCents(v) : v === null || v === undefined ? "none" : String(v));
  return (
    <ul className="text-gray-600">
      {changed.map((k) => <li key={k}>{k}: {show(k, before[k])} {"->"} {show(k, after[k])}</li>)}
    </ul>
  );
}

export default function GiftPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex flex-col gap-6">
      <Link href="/gifts" className="w-fit text-sm text-brand underline">Back to gifts</Link>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <GiftDetail params={params} />
      </Suspense>
    </div>
  );
}
