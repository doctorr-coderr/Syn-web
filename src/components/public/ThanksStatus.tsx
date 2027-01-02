"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

type View = "waiting" | "slow" | "succeeded" | "retry" | "cancelled" | "unknown";

const POLL_MS = 2000;
const SLOW_AFTER_MS = 60_000;

/**
 * Shows "Thank you" ONLY when the server says the gift is `succeeded`, and that only happens after
 * the verified webhook (FR-027). Being sent back from Stripe proves nothing, so we ask every 2 seconds.
 */
export default function ThanksStatus() {
  const { slug } = useParams<{ slug: string }>();
  const params = useSearchParams();
  const gift = params.get("gift");
  const recurring = params.get("recurring") === "1";
  const [view, setView] = useState<View>(gift ? "waiting" : "unknown");

  useEffect(() => {
    if (!gift) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();

    // The final view for a status we will not poll again, or null to keep waiting.
    const finalView = (status: string): View | null => {
      if (status === "succeeded") return "succeeded";
      if (status === "failed" || status === "expired") return "retry";
      if (status === "refunded" || status === "voided") return "cancelled";
      return null; // pending
    };

    async function check() {
      let next: View | null = null;
      try {
        const res = await fetch(`/api/v1/public/gifts/${encodeURIComponent(gift!)}/status`, { cache: "no-store" });
        if (res.status === 404) next = "unknown";
        else if (res.ok) next = finalView(((await res.json()) as { status: string }).status);
      } catch {
        // a network blip: just try again below
      }
      if (stopped) return;
      if (next) return setView(next);
      setView(Date.now() - started > SLOW_AFTER_MS ? "slow" : "waiting");
      timer = setTimeout(check, POLL_MS);
    }

    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [gift]);

  const back = (
    <Link href={`/c/${slug}`} className="text-brand underline">
      Back to the campaign
    </Link>
  );

  if (recurring && !gift) {
    // A recurring gift has no single gift to poll: its payments are confirmed one by one by Stripe's webhooks.
    return (
      <div className="flex flex-col gap-3" role="status">
        <h1 className="text-3xl font-bold">Thank you!</h1>
        <p>Your recurring gift is being set up. Stripe confirms each payment, and the organisation will send your receipt by email.</p>
        {back}
      </div>
    );
  }
  if (view === "succeeded") {
    return (
      <div className="flex flex-col gap-3" role="status">
        <h1 className="text-3xl font-bold">Thank you!</h1>
        <p>Your gift went through. It makes a real difference.</p>
        {back}
      </div>
    );
  }
  if (view === "retry") {
    return (
      <div className="flex flex-col gap-3" role="alert">
        <h1 className="text-3xl font-bold">Your gift did not go through</h1>
        <p>No money was taken. You can try again, or use a different card.</p>
        <Link href={`/c/${slug}`} className="w-fit rounded-md bg-give px-4 py-2 font-semibold text-white">
          Try again
        </Link>
      </div>
    );
  }
  if (view === "cancelled") {
    return (
      <div className="flex flex-col gap-3" role="status">
        <h1 className="text-3xl font-bold">This gift was cancelled</h1>
        <p>It was refunded or voided, so it does not count.</p>
        {back}
      </div>
    );
  }
  if (view === "unknown") {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-3xl font-bold">We could not find that gift</h1>
        <p>The link may be incomplete.</p>
        {back}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" role="status" aria-live="polite">
      <h1 className="text-3xl font-bold">Confirming your gift...</h1>
      <p>
        {view === "slow"
          ? "The confirmation is taking a little longer than usual. You can close this page: we will email you when it is confirmed."
          : "Please keep this page open for a moment."}
      </p>
    </div>
  );
}
