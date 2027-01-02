import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import BatchControls from "@/components/messages/BatchControls";
import MessagingGate from "@/components/messages/MessagingGate";
import { NotFoundError } from "@/server/http/errors";
import { parseId } from "@/server/http/ids";
import { getBatchDetail } from "@/server/messaging/send";

export default function SentMessagePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex flex-col gap-6">
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <MessagingGate needsPlus={false}>
          {async (user) => {
            const { id } = await params;
            let detail;
            try { detail = await getBatchDetail(user.organizationId, parseId(id, "Message")); } catch (e) { if (e instanceof NotFoundError) notFound(); throw e; }
            const { batch: b, problems, excluded } = detail;
            const waiting = Math.max(0, b.recipientCount - b.sentCount - b.failedCount - b.skippedCount);
            const active = b.status === "queued" || b.status === "sending";
            return (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h1 className="text-2xl font-bold">{b.channel === "sms" ? "Text message" : b.subject}</h1>
                  <Link href="/messages/campaigns" className="text-sm text-brand underline">All sent messages</Link>
                </div>
                <p className="text-sm text-gray-500">{b.createdAt.toLocaleString("en-US")} · {b.channel === "sms" ? "SMS (simulated)" : "Email"}</p>
                <dl className="grid max-w-xl grid-cols-2 gap-3 sm:grid-cols-4">
                  {[["Chosen", b.recipientCount], ["Sent", b.sentCount], ["Failed", b.failedCount], ["Skipped", b.skippedCount]].map(([k, v]) => (
                    <div key={k} className="rounded-lg bg-lavender p-3"><dt className="text-xs text-gray-600">{k}</dt><dd className="text-2xl font-bold text-navy">{v}</dd></div>
                  ))}
                </dl>
                {active && waiting > 0 && <p className="text-sm text-gray-600">{waiting} still waiting.</p>}
                <BatchControls id={b.id} active={active} failed={b.failedCount} />
                {(excluded.noConsent > 0 || excluded.noContact > 0) && (
                  <p className="text-sm text-gray-600">Left out when it was queued: {excluded.noConsent} did not agree, {excluded.noContact} had no address or number.</p>
                )}
                <section className="flex max-w-xl flex-col gap-2">
                  <h2 className="text-lg font-semibold">The message</h2>
                  <p className="whitespace-pre-line rounded-lg border border-lavender p-3 text-sm">{b.body}</p>
                </section>
                {problems.length > 0 && (
                  <section className="flex max-w-xl flex-col gap-2">
                    <h2 className="text-lg font-semibold">Not sent</h2>
                    <ul className="flex flex-col divide-y divide-lavender rounded-lg border border-lavender text-sm">
                      {problems.map((p) => (
                        <li key={`${p.donorId}`} className="flex flex-wrap justify-between gap-2 p-3">
                          <span>{p.donorName ?? "Donor"} <span className="text-gray-500">({p.address})</span></span>
                          <span className={p.status === "failed" ? "text-give" : "text-gray-600"}>{p.status === "failed" ? "Failed" : "Skipped"}: {p.detail}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </>
            );
          }}
        </MessagingGate>
      </Suspense>
    </div>
  );
}
