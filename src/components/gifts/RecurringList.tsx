import Link from "next/link";
import CancelRecurringButton from "@/components/gifts/CancelRecurringButton";
import { formatCents } from "@/lib/money";
import type { SubscriptionRow } from "@/server/subscriptions";

const LABEL = { active: "Active", past_due: "Payment failed", canceled: "Cancelled" } as const;

/** A plain list of recurring gifts, shared by the recurring page and the donor page. */
export default function RecurringList({ rows, canManage, showDonor }: { rows: SubscriptionRow[]; canManage: boolean; showDonor: boolean }) {
  if (rows.length === 0) return <p className="text-sm text-gray-500">No recurring gifts yet.</p>;
  return (
    <ul className="flex flex-col divide-y divide-lavender rounded-lg border border-lavender">
      {rows.map((s) => (
        <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <div className="flex flex-col">
            <span className="font-semibold text-navy">{formatCents(s.amountCents)} every {s.interval}</span>
            <span className="text-gray-500">
              {showDonor && s.donorId && <><Link href={`/donors/${s.donorId}`} className="text-brand underline">{s.donorName ?? "Donor"}</Link> · </>}
              {s.campaignTitle ?? "General gift"} · since {s.createdAt.toLocaleDateString("en-US")}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="rounded-full bg-lavender px-2 py-0.5 text-xs text-navy">{LABEL[s.status]}</span>
            {canManage && s.status !== "canceled" && <CancelRecurringButton id={s.id} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
