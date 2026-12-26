"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import Field from "@/components/forms/Field";
import SubmitButton from "@/components/forms/SubmitButton";
import DonorPicker, { type PickedDonor } from "@/components/gifts/DonorPicker";
import { sendJson } from "@/lib/api";
import { parseDollarsToCents } from "@/lib/money";

export const METHOD_OPTIONS = [
  ["cash", "Cash"], ["cheque", "Cheque"], ["zelle", "Zelle"], ["bank_transfer", "Bank transfer"], ["other", "Other"],
] as const;

type Props = { campaigns: { id: string; title: string }[]; today: string; initialDonorId?: string };

/** Record a gift that arrived outside Syn. Dollars are typed by a person and sent as whole cents. */
export default function OfflineGiftForm({ campaigns, today }: Props) {
  const router = useRouter();
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [donor, setDonor] = useState<PickedDonor | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setMessage("");
    const problems: Record<string, string> = {};
    const cents = parseDollarsToCents(String(form.get("amount") ?? ""));
    if (cents === null || cents === 0) problems.amountCents = "Enter an amount like 50 or 12.50";
    if (mode === "existing" && !donor) problems.donorId = "Choose a donor, or switch to New donor";
    if (Object.keys(problems).length > 0) { setFields(problems); return; }
    setFields({});

    const body: Record<string, unknown> = {
      amountCents: cents,
      receivedOn: form.get("receivedOn"),
      method: form.get("method"),
      campaignId: String(form.get("campaignId") ?? "") || null,
      note: String(form.get("note") ?? ""),
    };
    if (mode === "existing") body.donorId = donor!.id;
    else body.newDonor = { name: String(form.get("donorName") ?? ""), email: String(form.get("donorEmail") ?? "").trim(), phone: String(form.get("donorPhone") ?? "").trim() };

    setPending(true);
    const result = await sendJson<{ gift: { id: string } }>("POST", "/api/v1/gifts/offline", body);
    setPending(false);
    if (!result.ok) {
      const f = { ...result.error.fields };
      // errors about the new donor come back as "newDonor.name" and so on
      setFields(Object.fromEntries(Object.entries(f).map(([k, v]) => [k.replace("newDonor.", "donor_"), v])));
      setMessage(result.error.message);
      return;
    }
    router.push(`/gifts/${result.data.gift.id}`);
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="flex max-w-xl flex-col gap-4" noValidate>
      <fieldset className="flex flex-col gap-3">
        <legend className="text-sm font-medium text-navy">Donor</legend>
        <div className="flex gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" checked={mode === "existing"} onChange={() => setMode("existing")} /> Existing donor</label>
          <label className="flex items-center gap-2"><input type="radio" checked={mode === "new"} onChange={() => setMode("new")} /> New donor</label>
        </div>
        {mode === "existing" ? (
          <DonorPicker value={donor} onChange={setDonor} error={fields.donorId} />
        ) : (
          <div className="flex flex-col gap-3">
            <Field label="Name" name="donorName" required maxLength={120} error={fields.donor_name} />
            <Field label="Email (optional)" name="donorEmail" type="email" error={fields.donor_email} hint="If this email is already a donor, that donor is used." />
            <Field label="Phone (optional)" name="donorPhone" type="tel" error={fields.donor_phone} />
          </div>
        )}
      </fieldset>

      <Field label="Amount in dollars" name="amount" inputMode="decimal" required error={fields.amountCents} hint="For example 50 or 12.50" />
      <Field label="Date received" name="receivedOn" type="date" defaultValue={today} max={today} required error={fields.receivedOn} />

      <div className="flex flex-col gap-1">
        <label htmlFor="method" className="text-sm font-medium text-navy">How it was received</label>
        <select id="method" name="method" defaultValue="cash" className="rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand">
          {METHOD_OPTIONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        {fields.method && <p className="text-sm text-give">{fields.method}</p>}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="campaignId" className="text-sm font-medium text-navy">Campaign (optional)</label>
        <select id="campaignId" name="campaignId" defaultValue="" className="rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand">
          <option value="">No campaign</option>
          {campaigns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        {fields.campaignId && <p className="text-sm text-give">{fields.campaignId}</p>}
      </div>

      <Field label="Reference note (optional)" name="note" maxLength={500} error={fields.note} hint="For example a cheque number" />

      {message && Object.keys(fields).length === 0 && <p role="alert" className="text-sm text-give">{message}</p>}
      <div className="flex items-center gap-4">
        <SubmitButton pending={pending}>Record gift</SubmitButton>
        <Link href="/gifts" className="text-sm text-brand underline">Back to gifts</Link>
      </div>
    </form>
  );
}
