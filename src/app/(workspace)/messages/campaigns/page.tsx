import Link from "next/link";
import { Suspense } from "react";
import MessagingGate from "@/components/messages/MessagingGate";
import { listBatches } from "@/server/messaging/send";

const STATUS = { queued: "Waiting", sending: "Sending", done: "Sent", failed: "Failed" } as const;

export default function SentMessagesPage() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Sent messages</h1>
        <Link href="/messages/new" className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">Write a message</Link>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        {/* history stays readable after a drop to Free: needsPlus is false */}
        <MessagingGate needsPlus={false}>
          {async (user) => {
            const batches = await listBatches(user.organizationId);
            if (batches.length === 0) return <p className="text-sm text-gray-500">Nothing sent yet.</p>;
            return (
              <ul className="flex max-w-3xl flex-col divide-y divide-lavender rounded-lg border border-lavender">
                {batches.map((b) => (
                  <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                    <div className="flex min-w-0 flex-col">
                      <Link href={`/messages/campaigns/${b.id}`} className="truncate font-semibold text-navy underline-offset-2 hover:underline">{b.channel === "sms" ? `SMS: ${b.body.slice(0, 50)}` : b.subject}</Link>
                      <span className="text-gray-500">{b.createdAt.toLocaleString("en-US")} · {b.recipientCount} {b.recipientCount === 1 ? "person" : "people"}</span>
                    </div>
                    <div className="flex items-center gap-3 text-gray-600">
                      <span>{b.sentCount} sent{b.failedCount > 0 && <>, <span className="text-give">{b.failedCount} failed</span></>}</span>
                      <span className="rounded-full bg-lavender px-2 py-0.5 text-xs text-navy">{STATUS[b.status]}</span>
                    </div>
                  </li>
                ))}
              </ul>
            );
          }}
        </MessagingGate>
      </Suspense>
    </div>
  );
}
