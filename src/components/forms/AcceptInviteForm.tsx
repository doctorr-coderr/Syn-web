"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";
import { ROLE_LABELS, type RoleName } from "@/components/team/roles";
import Field from "./Field";
import SubmitButton from "./SubmitButton";

type Props = { token: string; organizationName: string; email: string; role: RoleName };

export default function AcceptInviteForm({ token, organizationName, email, role }: Props) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setMessage("");
    setFields({});
    const result = await postJson(`/api/v1/invitations/${encodeURIComponent(token)}/accept`, {
      password: form.get("password"),
    });
    setPending(false);
    if (!result.ok) {
      setFields(result.error.fields);
      setMessage(result.error.message);
      return;
    }
    router.push("/dashboard");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <h1 className="text-2xl font-bold">Join {organizationName}</h1>
      <p className="text-sm">
        You were invited as <strong>{ROLE_LABELS[role].name}</strong> with the email <strong>{email}</strong>. Choose a password to
        finish.
      </p>
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        hint="At least 10 characters"
        required
        error={fields.password}
      />
      {message && Object.keys(fields).length === 0 && (
        <p role="alert" className="text-sm text-give">
          {message}
        </p>
      )}
      <SubmitButton pending={pending}>Create my account</SubmitButton>
    </form>
  );
}
