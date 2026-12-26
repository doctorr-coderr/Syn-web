"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";

type Props = {
  giftId: string;
  /** What to offer: the first receipt, or resend / correct an existing one. */
  mode: "issue" | "manage";
};

const button = "rounded-md border border-navy px-3 py-1.5 text-sm font-semibold text-navy hover:bg-lavender disabled:opacity-60";

/** The buttons of the receipt box. Each one calls POST /api/v1/gifts/:id/receipt and then refreshes the page. */
export default function ReceiptActions({ giftId, mode }: Props) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [correcting, setCorrecting] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState("");

  async function run(action: "issue" | "resend" | "reissue", body: { reason?: string } = {}) {
    setPending(true);
    setError("");
    setMessage("");
    setReasonError("");
    const result = await postJson(`/api/v1/gifts/${giftId}/receipt`, { action, ...body });
    setPending(false);
    if (!result.ok) {
      if (result.error.fields.reason) setReasonError(result.error.fields.reason);
      else setError(result.error.message);
      return;
    }
    setMessage(action === "resend" ? "Email sent." : action === "reissue" ? "Corrected receipt created." : "Receipt issued.");
    setCorrecting(false);
    setReason("");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {mode === "issue" ? (
          <button type="button" className={button} disabled={pending} onClick={() => run("issue")}>
            Issue receipt
          </button>
        ) : (
          <>
            <button type="button" className={button} disabled={pending} onClick={() => run("resend")}>
              Resend email
            </button>
            <button type="button" className={button} disabled={pending} onClick={() => setCorrecting((v) => !v)} aria-expanded={correcting}>
              Correct receipt
            </button>
          </>
        )}
      </div>

      {correcting && (
        <form
          className="flex max-w-md flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run("reissue", { reason });
          }}
        >
          <label htmlFor={`reason-${giftId}`} className="text-sm font-medium text-navy">
            Why is it being corrected?
          </label>
          <input
            id={`reason-${giftId}`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            className="rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand"
          />
          {reasonError && <p role="alert" className="text-sm text-give">{reasonError}</p>}
          <p className="text-sm text-gray-500">
            This makes a new version with the same number, using today&apos;s donor and organisation details, and emails it. The earlier version stays.
          </p>
          <button type="submit" className={button + " w-fit"} disabled={pending}>
            Create corrected receipt
          </button>
        </form>
      )}

      {error && <p role="alert" className="text-sm text-give">{error}</p>}
      {message && <p role="status" className="text-sm text-navy">{message}</p>}
    </div>
  );
}
