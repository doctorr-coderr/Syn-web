"use client";

import { useState } from "react";
import { postJson } from "@/lib/api";
import { formatCents, parseDollarsToCents } from "@/lib/money";
import { quote } from "@/server/fees";

const MIN_CENTS = 100;
const MAX_CENTS = 5_000_000;

type Props = { slug: string; suggestedAmountsCents: number[]; allowCoverFees: boolean };

/**
 * The Give form. A client component, so the campaign page itself can stay cached.
 * The donor types dollars; we turn them into whole cents (no floating point) and the server
 * checks everything again. Syn never sees a card number: the card is typed on Stripe's own page.
 */
export default function DonateForm({ slug, suggestedAmountsCents, allowCoverFees }: Props) {
  const [chosen, setChosen] = useState<number | null>(suggestedAmountsCents[0] ?? null);
  const [custom, setCustom] = useState("");
  const [cover, setCover] = useState(false);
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
      email: email.trim() || undefined,
    });
    if (!result.ok) {
      setPending(false);
      setError(result.error.fields.email ?? result.error.fields.amountCents ?? result.error.message);
      return;
    }
    window.location.assign(result.data.url); // off to Stripe's page; the button stays disabled meanwhile
  }

  return (
    <form onSubmit={give} className="flex flex-col gap-4" noValidate>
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
            {q && cover && <strong className="block text-navy">Total {formatCents(q.charge)}</strong>}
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
        {pending ? "Taking you to the payment page..." : q ? `Give ${formatCents(q.charge)}` : "Give"}
      </button>
      <p className="text-center text-xs text-gray-500">
        You pay on Stripe&apos;s secure page. This site is in test mode: no real money is charged.
      </p>
    </form>
  );
}
