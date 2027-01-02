"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { sendJson } from "@/lib/api";

/** Reloads the page every 3 seconds while a message is still being sent, and offers a retry for failures. */
export default function BatchControls({ id, active, failed }: { id: string; active: boolean; failed: number }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [active, router]);

  async function retry() {
    setPending(true); setMessage("");
    const res = await sendJson("POST", `/api/v1/messages/batches/${id}/retry`, {});
    setPending(false);
    if (!res.ok) { setMessage(res.error.message); return; }
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {active && <span role="status" className="text-sm text-gray-600">Sending... this page updates by itself.</span>}
      {!active && failed > 0 && (
        <button type="button" onClick={retry} disabled={pending} className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender disabled:opacity-60">{pending ? "Queuing..." : `Retry ${failed} failed`}</button>
      )}
      {message && <span role="alert" className="text-sm text-give">{message}</span>}
    </div>
  );
}
