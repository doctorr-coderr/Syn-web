"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Field from "@/components/forms/Field";
import SubmitButton from "@/components/forms/SubmitButton";
import { sendJson } from "@/lib/api";

export type OrgDetailsValues = { legalName: string; address: string; taxId: string };

/** The legal details printed on every receipt (FR-041). */
export default function OrgDetailsForm({ initial }: { initial: OrgDetailsValues }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setMessage("");
    setSaved(false);
    setPending(true);
    const result = await sendJson("PATCH", "/api/v1/org", {
      legalName: String(form.get("legalName") ?? ""),
      address: String(form.get("address") ?? ""),
      taxId: String(form.get("taxId") ?? ""),
    });
    setPending(false);
    if (!result.ok) {
      setFields(result.error.fields);
      setMessage(result.error.message);
      return;
    }
    setFields({});
    setSaved(true);
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <Field label="Legal name" name="legalName" defaultValue={initial.legalName} maxLength={200} error={fields.legalName} />
      <div className="flex flex-col gap-1">
        <label htmlFor="address" className="text-sm font-medium text-navy">Address</label>
        <textarea
          id="address"
          name="address"
          rows={3}
          maxLength={500}
          defaultValue={initial.address}
          className="rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand"
        />
        {fields.address && <p className="text-sm text-give">{fields.address}</p>}
      </div>
      <Field label="Tax ID" name="taxId" defaultValue={initial.taxId} maxLength={50} error={fields.taxId} />
      {message && Object.keys(fields).length === 0 && <p role="alert" className="text-sm text-give">{message}</p>}
      {saved && <p role="status" className="text-sm text-navy">Saved.</p>}
      <SubmitButton pending={pending}>Save details</SubmitButton>
    </form>
  );
}
