"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/api";

type Domain = { hostname: string; verified: boolean; recordName: string; recordValue: string };

export default function DomainPanel({ domain }: { domain: Domain | null }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function call(method: string, url: string, body?: unknown) {
    setPending(true);
    setMessage("");
    const res = await sendJson(method, url, body ?? {});
    setPending(false);
    if (!res.ok) { setMessage(res.error.fields.hostname ?? res.error.message); return false; }
    router.refresh();
    return true;
  }

  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await call("POST", "/api/v1/org/domain", { hostname: String(new FormData(e.currentTarget).get("hostname") ?? "") });
  }

  if (!domain) {
    return (
      <form onSubmit={add} className="flex max-w-xl flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-navy">Your domain name</span>
          <input name="hostname" required placeholder="give.example.org" className="rounded-md border border-gray-300 px-3 py-2 text-base" />
        </label>
        <button type="submit" disabled={pending} className="self-start rounded-md bg-navy px-4 py-2 font-semibold text-white disabled:opacity-60">Add domain</button>
        {message && <p role="alert" className="text-sm text-give">{message}</p>}
      </form>
    );
  }
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <p>
        <strong className="text-navy">{domain.hostname}</strong>{" "}
        <span className="rounded-full bg-lavender px-2.5 py-0.5 text-sm font-semibold text-navy">{domain.verified ? "Verified" : "Waiting for DNS"}</span>
      </p>
      {!domain.verified && (
        <div className="flex flex-col gap-2 text-sm">
          <p>At your DNS provider, add this TXT record, then press Check. DNS changes can take a few minutes.</p>
          <dl className="grid grid-cols-[5rem_1fr] gap-y-1 rounded-md bg-lavender p-3">
            <dt className="text-gray-600">Type</dt><dd>TXT</dd>
            <dt className="text-gray-600">Name</dt><dd className="break-all font-mono">{domain.recordName}</dd>
            <dt className="text-gray-600">Value</dt><dd className="break-all font-mono">{domain.recordValue}</dd>
          </dl>
          <p className="text-gray-600">You also point the name at this Syn site, and your host provides the HTTPS certificate.</p>
        </div>
      )}
      {domain.verified && <p className="text-sm text-gray-600">Visitors to {domain.hostname} see your newest published campaign. Campaign pages are at {domain.hostname}/your-campaign-link.</p>}
      <div className="flex flex-wrap items-center gap-4">
        {!domain.verified && <button type="button" disabled={pending} onClick={() => call("POST", "/api/v1/org/domain/verify")} className="rounded-md bg-navy px-4 py-2 font-semibold text-white disabled:opacity-60">{pending ? "Checking..." : "Check now"}</button>}
        <button type="button" disabled={pending} onClick={() => call("DELETE", "/api/v1/org/domain")} className="text-sm text-give underline">Remove domain</button>
      </div>
      {message && <p role="alert" className="text-sm text-give">{message}</p>}
    </div>
  );
}
