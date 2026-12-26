"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Field from "@/components/forms/Field";
import SubmitButton from "@/components/forms/SubmitButton";
import { METHOD_OPTIONS } from "@/components/gifts/OfflineGiftForm";
import { sendJson } from "@/lib/api";
import { parseDollarsToCents } from "@/lib/money";

export type EditableGift = {
  id: string; amountInput: string; receivedOn: string; method: string; campaignId: string | null; note: string;
};

/** Edit or void an offline gift. Both need a reason, which goes into the audit trail. */
export default function GiftActions({ gift, campaigns, today }: { gift: EditableGift; campaigns: { id: string; title: string }[]; today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState<"edit" | "void" | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});

  async function submit(kind: "edit" | "void", e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setMessage("");
    const reason = String(form.get("reason") ?? "");
    let result;
    setPending(true);
    if (kind === "void") {
      result = await sendJson("POST", `/api/v1/gifts/${gift.id}/void`, { reason });
    } else {
      const cents = parseDollarsToCents(String(form.get("amount") ?? ""));
      if (cents === null || cents === 0) { setPending(false); setFields({ amountCents: "Enter an amount like 50 or 12.50" }); return; }
      result = await sendJson("PATCH", `/api/v1/gifts/${gift.id}`, {
        amountCents: cents, receivedOn: form.get("receivedOn"), method: form.get("method"),
        campaignId: String(form.get("campaignId") ?? "") || null, note: String(form.get("note") ?? ""), reason,
      });
    }
    setPending(false);
    if (!result.ok) { setFields(result.error.fields); setMessage(result.error.message); return; }
    setFields({}); setOpen(null);
    router.refresh();
  }

  if (!open) {
    return (
      <div className="flex gap-3">
        <button type="button" onClick={() => setOpen("edit")} className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender">Edit</button>
        <button type="button" onClick={() => setOpen("void")} className="rounded-md border border-give px-4 py-2 font-semibold text-give hover:bg-lavender">Void</button>
      </div>
    );
  }

  const reasonField = <Field label="Reason (kept in the audit trail)" name="reason" required minLength={3} maxLength={500} error={fields.reason} />;
  return (
    <form onSubmit={(e) => submit(open, e)} className="flex max-w-xl flex-col gap-4 rounded-lg border border-lavender p-4" noValidate>
      {open === "void" ? (
        <>
          <h2 className="text-lg font-semibold text-navy">Void this gift</h2>
          <p className="text-sm text-gray-600">A voided gift leaves every total. The record stays, with your reason. This cannot be undone.</p>
          {reasonField}
        </>
      ) : (
        <>
          <h2 className="text-lg font-semibold text-navy">Edit this gift</h2>
          <Field label="Amount in dollars" name="amount" inputMode="decimal" defaultValue={gift.amountInput} error={fields.amountCents} />
          <Field label="Date received" name="receivedOn" type="date" defaultValue={gift.receivedOn} max={today} error={fields.receivedOn} />
          <div className="flex flex-col gap-1">
            <label htmlFor="method" className="text-sm font-medium text-navy">How it was received</label>
            <select id="method" name="method" defaultValue={gift.method} className="rounded-md border border-gray-300 px-3 py-2">
              {METHOD_OPTIONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="campaignId" className="text-sm font-medium text-navy">Campaign</label>
            <select id="campaignId" name="campaignId" defaultValue={gift.campaignId ?? ""} className="rounded-md border border-gray-300 px-3 py-2">
              <option value="">No campaign</option>
              {campaigns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </div>
          <Field label="Reference note" name="note" defaultValue={gift.note} maxLength={500} error={fields.note} />
          {reasonField}
        </>
      )}
      {message && <p role="alert" className="text-sm text-give">{message}</p>}
      <div className="flex items-center gap-4">
        <SubmitButton pending={pending}>{open === "void" ? "Void gift" : "Save changes"}</SubmitButton>
        <button type="button" onClick={() => { setOpen(null); setFields({}); setMessage(""); }} className="text-sm text-brand underline">Cancel</button>
      </div>
    </form>
  );
}
