"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import Field from "@/components/forms/Field";
import SubmitButton from "@/components/forms/SubmitButton";
import { sendJson } from "@/lib/api";

export type DonorFormValues = {
  id?: string;
  name: string;
  email: string;
  phone: string;
  tags: string[];
  consentEmail: boolean;
  consentSms: boolean;
};

const EMPTY: DonorFormValues = { name: "", email: "", phone: "", tags: [], consentEmail: false, consentSms: false };

/** Add (no id) or edit (with id) a donor. Tags are typed separated by commas. */
export default function DonorForm({ initial = EMPTY, canEdit = true }: { initial?: DonorFormValues; canEdit?: boolean }) {
  const router = useRouter();
  const editing = Boolean(initial.id);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setMessage("");
    setSaved(false);
    const body = {
      name: form.get("name"),
      email: String(form.get("email") ?? "").trim(),
      phone: String(form.get("phone") ?? "").trim(),
      tags: String(form.get("tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean),
      consentEmail: form.get("consentEmail") === "on",
      consentSms: form.get("consentSms") === "on",
    };

    setPending(true);
    const result = editing
      ? await sendJson<{ donor: { id: string } }>("PATCH", `/api/v1/donors/${initial.id}`, body)
      : await sendJson<{ donor: { id: string } }>("POST", "/api/v1/donors", body);
    setPending(false);

    if (!result.ok) {
      setFields(result.error.fields);
      setMessage(result.error.message);
      return;
    }
    setFields({});
    if (editing) {
      setSaved(true);
      router.refresh();
    } else {
      router.push(`/donors/${result.data.donor.id}`);
      router.refresh();
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex max-w-xl flex-col gap-4" noValidate>
      <fieldset disabled={!canEdit} className="flex flex-col gap-4">
        <Field label="Name" name="name" defaultValue={initial.name} required maxLength={120} error={fields.name} />
        <Field label="Email" name="email" type="email" defaultValue={initial.email} error={fields.email} />
        <Field label="Phone" name="phone" type="tel" defaultValue={initial.phone} error={fields.phone} />
        <Field
          label="Tags"
          name="tags"
          defaultValue={initial.tags.join(", ")}
          hint="Separate with commas, for example major donor, board"
          error={fields.tags}
        />
        <div className="flex flex-col gap-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="consentEmail" defaultChecked={initial.consentEmail} className="h-4 w-4" />
            Agreed to receive email
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="consentSms" defaultChecked={initial.consentSms} className="h-4 w-4" />
            Agreed to receive text messages
          </label>
        </div>
      </fieldset>

      {message && Object.keys(fields).length === 0 && <p role="alert" className="text-sm text-give">{message}</p>}
      {saved && <p role="status" className="text-sm text-navy">Saved.</p>}

      <div className="flex items-center gap-4">
        {canEdit && <SubmitButton pending={pending}>{editing ? "Save changes" : "Add donor"}</SubmitButton>}
        <Link href="/donors" className="text-sm text-brand underline">Back to donors</Link>
      </div>
    </form>
  );
}
