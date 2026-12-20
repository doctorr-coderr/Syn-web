"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";
import Field from "./Field";
import SubmitButton from "./SubmitButton";

export default function SignInForm() {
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
    const result = await postJson("/api/v1/auth/staff/login", {
      email: form.get("email"),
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
      <h1 className="text-2xl font-bold">Sign in</h1>
      <Field label="Email" name="email" type="email" autoComplete="email" required error={fields.email} />
      <Field label="Password" name="password" type="password" autoComplete="current-password" required error={fields.password} />
      {message && Object.keys(fields).length === 0 && (
        <p role="alert" className="text-sm text-give">
          {message}
        </p>
      )}
      <SubmitButton pending={pending}>Sign in</SubmitButton>
      <p className="flex justify-between text-sm">
        <Link href="/forgot-password" className="text-brand underline">
          Forgot your password?
        </Link>
        <Link href="/sign-up" className="text-brand underline">
          Create an organisation
        </Link>
      </p>
    </form>
  );
}
