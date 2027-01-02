// The page behind the link at the bottom of every email. Opening it changes NOTHING (mail scanners open links);
// only the button does. No sign-in. A bad or unknown link shows the same plain message and nothing else.
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import UnsubscribeButton from "@/components/messages/UnsubscribeButton";
import { getUnsubscribeInfo } from "@/server/messaging/unsubscribe";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false } };

async function Content({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const info = await getUnsubscribeInfo(token);
  if (!info) return <p>This unsubscribe link is not valid. If you keep getting emails you do not want, reply to one of them and ask to be removed.</p>;
  if (info.alreadyUnsubscribed) return <p role="status" className="font-medium text-navy">You are already unsubscribed from emails from {info.organizationName}.</p>;
  return (
    <>
      <p>Stop getting emails from <strong>{info.organizationName}</strong>?</p>
      <UnsubscribeButton token={token} />
    </>
  );
}

export default function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-4 px-4 py-12">
      <h1 className="text-2xl font-bold text-navy">Unsubscribe</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <Content params={params} />
      </Suspense>
    </main>
  );
}
