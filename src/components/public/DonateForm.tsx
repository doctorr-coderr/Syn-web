"use client";

import { useState } from "react";
import { postJson } from "@/lib/api";
import { formatCents, parseDollarsToCents } from "@/lib/money";
import { quote } from "@/server/fees";

const MIN_CENTS = 100;
const MAX_CENTS = 5_000_000;

type Frequency = "once" | "month" | "year";
type Props = {
  slug: string;
  suggestedAmountsCents: number[];
  allowCoverFees: boolean;
  /** The organisation's plan includes recurring gifts (Plus). Free organisations only take one-time gifts. */
  recurringEnabled?: boolean;
  /** Shown inside another website's iframe: Stripe cannot be framed, so the payment page opens in the whole browser window. */
  embedded?: boolean;
};

const FREQUENCIES: { value: Frequency; label: string }[] = [
  { value: "once", label: "Give once" },
  { value: "month", label: "Monthly" },
  { value: "year", label: "Yearly" },
];

/**
 * The Give form. A client component, so the campaign page itself can stay cached.
 * The donor types dollars; we turn them into whole cents (no floating point) and the server
 * checks everything again. Syn never sees a card number: the card is typed on Stripe's own page.
 */
export default function DonateForm({ slug, suggestedAmountsCents, allowCoverFees, recurringEnabled = false, embedded = false }: Props) {
  const [chosen, setChosen] = useState<number | null>(suggestedAmountsCents[0] ?? null);
  const [custom, setCustom] = useState("");
  const [cover, setCover] = useState(false);
  const [frequency, setFrequency] = useState<Frequency>("once");
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  // A typed amount wins over a chosen button.
  const typed = custom.trim() === "" ? null : parseDollarsToCents(custom);
  const customInvalid = custom.trim() !== "" && typed === null;
  const amountCents = custom.trim() !== "" ? typed : chosen;
  const inRange = amountCents !== null && amountCents >= MIN_CENTS && amountCents <= MAX_CENTS;
  const q = inRange ? quote(amountCents, allowCoverFees && cover) : null;

  async function give(e: React.FormEvent) {
    e.preventDefault();
    if (!inRange) {
      setError(`Choose an amount between ${formatCents(MIN_CENTS)} and ${formatCents(MAX_CENTS)}.`);
      return;
    }
    setPending(true);
    setError("");
    const result = await postJson<{ url: string }>(`/api/v1/public/campaigns/${slug}/checkout`, {
      amountCents,
      coverFees: allowCoverFees && cover,
      frequency: recurringEnabled ? frequency : "once",
      email: email.trim() || undefined,
    });
    if (!result.ok) {
      setPending(false);
      setError(result.error.fields.email ?? result.error.fields.amountCents ?? result.error.message);
      return;
    }
    // Off to Stripe's page; the button stays disabled meanwhile. Inside an iframe the whole window goes, because Stripe refuses to be framed.
    if (embedded) {
      try { window.top!.location.assign(result.data.url); return; } catch { /* a sandboxed frame: fall through */ }
      window.open(result.data.url, "_blank", "noopener");
      setPending(false);
      return;
    }
    window.location.assign(result.data.url);
  }

  return (
    <form onSubmit={give} className="flex flex-col gap-4" noValidate>
      {recurringEnabled && (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-lg font-semibold">How often?</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="How often">
            {FREQUENCIES.map((f) => (
              <button
                key={f.value}
                type="button"
                role="radio"
                aria-checked={frequency === f.value}
                onClick={() => setFrequency(f.value)}
                className={
                  "rounded-md border px-4 py-2 font-semibold " +
                  (frequency === f.value ? "border-navy bg-navy text-white" : "border-brand text-navy hover:bg-lavender")
                }
              >
                {f.label}
              </button>
            ))}
          </div>
          {frequency !== "once" && <p className="text-sm text-gray-600">Your card is charged this amount every {frequency}. You can ask the organisation to stop it at any time.</p>}
        </fieldset>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="text-lg font-semibold">Choose an amount</legend>
        <div className="flex flex-wrap gap-2">
          {suggestedAmountsCents.map((cents) => {
            const selected = custom.trim() === "" && chosen === cents;
            return (
              <button
                key={cents}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setChosen(cents);
                  setCustom("");
                }}
                className={
                  "min-w-20 rounded-md border px-4 py-2 font-semibold " +
                  (selected ? "border-navy bg-navy text-white" : "border-brand text-navy hover:bg-lavender")
                }
              >
                {formatCents(cents)}
              </button>
            );
          })}
        </div>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-navy">Or enter another amount in dollars</span>
          <input
            inputMode="decimal"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="for example 35 or 12.50"
            aria-invalid={customInvalid || undefined}
            className="rounded-md border border-gray-300 px-3 py-2 text-base focus:outline-2 focus:outline-brand"
          />
        </label>
        {customInvalid && <p className="text-sm text-give">Enter an amount like 35 or 12.50.</p>}
      </fieldset>

      {allowCoverFees && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={cover} onChange={(e) => setCover(e.target.checked)} className="mt-1 h-4 w-4" />
          <span>
            I&apos;ll cover the fees so the organisation receives my full gift
            {q && cover && <strong className="block text-navy">Total {formatCents(q.charge)}{frequency !== "once" && recurringEnabled ? ` each ${frequency}` : ""}</strong>}
          </span>
        </label>
      )}

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-navy">Email for your receipt (optional)</span>
        <input
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="rounded-md border border-gray-300 px-3 py-2 text-base focus:outline-2 focus:outline-brand"
        />
      </label>

      {error && (
        <p role="alert" className="text-sm text-give">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={pending || !inRange}
        className="w-full rounded-md bg-give px-4 py-3 text-lg font-semibold text-white hover:opacity-90 disabled:opacity-60"
      >
        {pending ? "Taking you to the payment page..." : q ? `Give ${formatCents(q.charge)}${recurringEnabled && frequency !== "once" ? ` every ${frequency}` : ""}` : "Give"}
      </button>
      <p className="text-center text-xs text-gray-500">
        You pay on Stripe&apos;s secure page. This site is in test mode: no real money is charged.
      </p>
    </form>
  );
}
