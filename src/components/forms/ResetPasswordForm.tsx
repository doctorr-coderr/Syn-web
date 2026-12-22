"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";
import Field from "./Field";
import SubmitButton from "./SubmitButton";

export default function ResetPasswordForm() {
  const token = useSearchParams().get("token") ?? "";
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setMessage("");
    setFields({});
    const result = await postJson("/api/v1/auth/password/reset", { token, password: form.get("password") });
    setPending(false);
    if (!result.ok) {
      setFields(result.error.fields);
      setMessage(result.error.message);
      return;
    }
    setDone(true);
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold">Password changed</h1>
        <p role="status">You can now sign in with your new password. You were signed out everywhere else.</p>
        <Link href="/sign-in" className="text-brand underline">
          Go to sign in
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <h1 className="text-2xl font-bold">Choose a new password</h1>
      <Field
        label="New password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        hint="At least 10 characters"
        error={fields.password}
      />
      {(fields.token || (message && !fields.password)) && (
        <p role="alert" className="text-sm text-give">
          {fields.token ?? message}{" "}
          <Link href="/forgot-password" className="text-brand underline">
            Ask for a new link
          </Link>
        </p>
      )}
      <SubmitButton pending={pending}>Change password</SubmitButton>
    </form>
  );
}
