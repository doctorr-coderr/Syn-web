"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";
import Field from "@/components/forms/Field";
import SubmitButton from "@/components/forms/SubmitButton";
import { ROLE_LABELS, ROLES } from "./roles";

type Created = { invitation: { email: string }; link: string };

export default function InviteForm() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<Created | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    setPending(true);
    setMessage("");
    setFields({});
    setCreated(null);
    const result = await postJson<Created>("/api/v1/team/invitations", {
      email: form.get("email"),
      role: form.get("role"),
    });
    setPending(false);
    if (!result.ok) {
      setFields(result.error.fields);
      setMessage(result.error.message);
      return;
    }
    formEl.reset();
    setCreated(result.data);
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4 rounded-lg border border-lavender p-5" noValidate>
      <h2 className="text-lg font-semibold">Invite someone</h2>
      <Field label="Email" name="email" type="email" autoComplete="off" required error={fields.email} />
      <div className="flex flex-col gap-1">
        <label htmlFor="role" className="text-sm font-medium text-navy">
          Role
        </label>
        <select
          id="role"
          name="role"
          defaultValue="viewer"
          className="rounded-md border border-gray-300 px-3 py-2 text-foreground focus:outline-2 focus:outline-brand"
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r].name} ({ROLE_LABELS[r].hint})
            </option>
          ))}
        </select>
        {fields.role && <p className="text-sm text-give">{fields.role}</p>}
      </div>
      {message && Object.keys(fields).length === 0 && (
        <p role="alert" className="text-sm text-give">
          {message}
        </p>
      )}
      <SubmitButton pending={pending}>Send invitation</SubmitButton>
      {created && (
        <div role="status" className="rounded-md bg-lavender/50 p-3 text-sm">
          <p>Invitation sent to {created.invitation.email}. You can also share this link (valid for 7 days):</p>
          <input
            readOnly
            value={created.link}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="Invitation link"
            className="mt-2 w-full rounded-md border border-gray-300 bg-white px-2 py-1 text-xs"
          />
        </div>
      )}
    </form>
  );
}
