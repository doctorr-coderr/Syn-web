"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/api";

/** Refund an online gift in full. Asks for a reason first; the gift changes when Stripe confirms. */
export default function RefundButton({ giftId, amountLabel }: { giftId: string; amountLabel: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get("reason") ?? "");
    setPending(true);
    setMessage("");
    const res = await sendJson("POST", `/api/v1/gifts/${giftId}/refund`, { reason });
    setPending(false);
    if (!res.ok) { setMessage(res.error.fields.reason ?? res.error.message); return; }
    router.refresh();
  }

  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className="rounded-md border border-give px-4 py-2 font-semibold text-give hover:bg-lavender/60">Refund this gift</button>;
  }
  return (
    <form onSubmit={submit} className="flex max-w-xl flex-col gap-3 rounded-md border border-give p-4">
      <p className="text-sm">The whole gift ({amountLabel}) goes back to the donor, and Syn&apos;s fee is returned with it. It shows as refunded once Stripe confirms, usually within a minute. This cannot be undone.</p>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-navy">Reason (kept in the audit trail)</span>
        <input name="reason" required minLength={3} maxLength={500} className="rounded-md border border-gray-300 px-3 py-2 text-base" />
      </label>
      <div className="flex gap-3">
        <button type="submit" disabled={pending} className="rounded-md bg-give px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60">{pending ? "Asking Stripe..." : "Refund"}</button>
        <button type="button" onClick={() => setOpen(false)} disabled={pending} className="text-sm text-brand underline">Cancel</button>
      </div>
      {message && <p role="alert" className="text-sm text-give">{message}</p>}
    </form>
  );
}
