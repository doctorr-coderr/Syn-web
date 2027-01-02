"use client";

import { useState } from "react";
import { sendJson } from "@/lib/api";

export default function UnsubscribeButton({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "pending" | "done" | "error">("idle");
  async function go() {
    setState("pending");
    const res = await sendJson("POST", `/api/v1/public/unsubscribe/${token}`, {});
    setState(res.ok ? "done" : "error");
  }
  if (state === "done") return <p role="status" className="font-medium text-navy">You are unsubscribed. You will not get any more emails from this organisation.</p>;
  return (
    <div className="flex flex-col gap-2">
      <button type="button" onClick={go} disabled={state === "pending"} className="w-fit rounded-md bg-navy px-5 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60">{state === "pending" ? "One moment..." : "Yes, unsubscribe me"}</button>
      {state === "error" && <p role="alert" className="text-sm text-give">Something went wrong. Please try again.</p>}
    </div>
  );
}
