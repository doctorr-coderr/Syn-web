"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";
import Field from "./Field";
import SubmitButton from "./SubmitButton";

export default function SignUpForm() {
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
    const result = await postJson("/api/v1/orgs", {
      organisationName: form.get("organisationName"),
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
      <h1 className="text-2xl font-bold">Create your organisation</h1>
      <Field label="Organisation name" name="organisationName" autoComplete="organization" required error={fields.organisationName} />
      <Field label="Your email" name="email" type="email" autoComplete="email" required error={fields.email} />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        hint="At least 10 characters"
        error={fields.password}
      />
      {message && Object.keys(fields).length === 0 && (
        <p role="alert" className="text-sm text-give">
          {message}
        </p>
      )}
      <SubmitButton pending={pending}>Create account</SubmitButton>
      <p className="text-sm">
        Already have an account?{" "}
        <Link href="/sign-in" className="text-brand underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}
