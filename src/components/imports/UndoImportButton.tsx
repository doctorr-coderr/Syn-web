"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";

export default function UndoImportButton({ importId, kind }: { importId: string; kind: "donors" | "gifts" }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function undo() {
    setBusy(true); setMessage("");
    const res = await postJson(`/api/v1/imports/${importId}/undo`);
    setBusy(false);
    if (!res.ok) { setMessage(res.error.message); return; }
    router.refresh();
  }

  if (!asking) return <button type="button" onClick={() => setAsking(true)} className="rounded-md border border-give px-4 py-2 font-semibold text-give hover:bg-lavender/60">Undo this import</button>;
  return (
    <div className="flex max-w-xl flex-col gap-3 rounded-md border border-give p-4">
      <p className="text-sm">
        {kind === "gifts"
          ? "Every gift from this import will be voided and leave your totals. Donors this import created are removed only if they have no gifts at all."
          : "Donors this import created will be removed. Donors it only filled in are left as they are."}
      </p>
      <div className="flex gap-3">
        <button type="button" onClick={undo} disabled={busy} className="rounded-md bg-give px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60">{busy ? "Undoing..." : "Yes, undo it"}</button>
        <button type="button" onClick={() => setAsking(false)} disabled={busy} className="text-sm text-brand underline">Cancel</button>
      </div>
      {message && <p role="alert" className="text-sm text-give">{message}</p>}
    </div>
  );
}
