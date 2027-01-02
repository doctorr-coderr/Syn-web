"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/api";

/** Stops a recurring gift. Asks "are you sure" first because the donor will not be charged again. */
export default function CancelRecurringButton({ id }: { id: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function cancel() {
    setPending(true);
    setMessage("");
    const res = await sendJson("POST", `/api/v1/subscriptions/${id}/cancel`, {});
    setPending(false);
    if (!res.ok) { setMessage(res.error.message); return; }
    setConfirming(false);
    router.refresh();
  }

  if (!confirming) return <button type="button" onClick={() => setConfirming(true)} className="text-sm text-give underline">Cancel</button>;
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <span>Stop future charges?</span>
      <button type="button" onClick={cancel} disabled={pending} className="rounded-md bg-give px-3 py-1 font-semibold text-white disabled:opacity-60">{pending ? "Stopping..." : "Yes, stop"}</button>
      <button type="button" onClick={() => setConfirming(false)} disabled={pending} className="text-brand underline">Keep</button>
      {message && <span role="alert" className="text-give">{message}</span>}
    </span>
  );
}
