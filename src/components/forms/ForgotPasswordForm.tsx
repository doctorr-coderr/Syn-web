"use client";

import Link from "next/link";
import { useState } from "react";
import { postJson } from "@/lib/api";
import Field from "./Field";
import SubmitButton from "./SubmitButton";

export default function ForgotPasswordForm() {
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
    const result = await postJson("/api/v1/auth/password/forgot", { email: form.get("email") });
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
        <h1 className="text-2xl font-bold">Check your email</h1>
        <p role="status">If that email has an account, we have sent a link to reset the password. It works for 1 hour.</p>
        <Link href="/sign-in" className="text-brand underline">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <h1 className="text-2xl font-bold">Forgot your password?</h1>
      <p>Enter your email and we will send you a link to choose a new one.</p>
      <Field label="Email" name="email" type="email" autoComplete="email" required error={fields.email} />
      {message && Object.keys(fields).length === 0 && (
        <p role="alert" className="text-sm text-give">
          {message}
        </p>
      )}
      <SubmitButton pending={pending}>Send reset link</SubmitButton>
      <Link href="/sign-in" className="text-sm text-brand underline">
        Back to sign in
      </Link>
    </form>
  );
}
