"use client";

import { useState } from "react";
import { postJson } from "@/lib/api";

export default function ConnectStripeButton({ label }: { label: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function connect() {
    setPending(true);
    setError("");
    const result = await postJson<{ url: string }>("/api/v1/org/stripe/connect-link");
    if (!result.ok) {
      setPending(false);
      setError(result.error.message);
      return;
    }
    window.location.assign(result.data.url); // Stripe's own onboarding page
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={connect}
        disabled={pending}
        className="w-fit rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60"
      >
        {pending ? "Opening Stripe..." : label}
      </button>
      {error && (
        <p role="alert" className="text-sm text-give">
          {error}
        </p>
      )}
    </div>
  );
}
