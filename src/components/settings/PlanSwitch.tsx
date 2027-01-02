"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/api";

/** Switch between Free and Plus. Syn does not bill organisations in this project, so the change is immediate. */
export default function PlanSwitch({ tier }: { tier: "free" | "plus" }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const target = tier === "plus" ? "free" : "plus";

  async function onClick() {
    if (target === "free" && !window.confirm("Switch to Free? Recurring gifts, your custom domain and the donor API stop working until you switch back. Your data is kept.")) return;
    setMessage("");
    setPending(true);
    const result = await sendJson("PUT", "/api/v1/org/tier", { tier: target });
    setPending(false);
    if (!result.ok) { setMessage(result.error.message); return; }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        className={target === "plus"
          ? "w-fit rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60"
          : "w-fit rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender disabled:opacity-60"}
      >
        {pending ? "Please wait..." : target === "plus" ? "Switch to Plus" : "Switch to Free"}
      </button>
      {message && <p role="alert" className="text-sm text-give">{message}</p>}
    </div>
  );
}
