import Link from "next/link";
import { Suspense } from "react";
import MessagingGate from "@/components/messages/MessagingGate";

const card = "flex flex-col gap-1 rounded-lg border border-lavender p-4 hover:bg-lavender/40";

export default function MessagesPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">Messages</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <MessagingGate>
          {() => (
            <div className="grid max-w-3xl gap-4 sm:grid-cols-3">
              <Link href="/messages/new" className={card}><span className="font-semibold text-navy">Write a message</span><span className="text-sm text-gray-600">Email the donors who agreed to hear from you.</span></Link>
              <Link href="/messages/campaigns" className={card}><span className="font-semibold text-navy">Sent messages</span><span className="text-sm text-gray-600">Who got what, and anything that failed.</span></Link>
              <Link href="/messages/templates" className={card}><span className="font-semibold text-navy">Templates</span><span className="text-sm text-gray-600">Reusable subjects and texts.</span></Link>
            </div>
          )}
        </MessagingGate>
      </Suspense>
    </div>
  );
}
