"use client";

import { useState } from "react";

/** Link and embed snippet for a published campaign. The host is read in the browser, so it is always the real one. */
export default function SharePanel({ slug }: { slug: string }) {
  const [copied, setCopied] = useState("");
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const link = `${origin}/c/${slug}`;
  const snippet = `<script src="${origin}/embed.js" data-campaign="${slug}" async></script>`;

  async function copy(what: string, text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(what); } catch { setCopied(""); }
  }

  return (
    <section className="flex max-w-xl flex-col gap-3 rounded-lg border border-lavender p-4">
      <h2 className="text-lg font-semibold text-navy">Share and embed</h2>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-navy">Link</span>
        <span className="flex gap-2">
          <input readOnly value={link} className="min-w-0 flex-1 rounded-md border border-gray-300 px-3 py-2 text-sm" />
          <button type="button" onClick={() => copy("link", link)} className="rounded-md border border-navy px-3 py-2 text-sm font-semibold text-navy">{copied === "link" ? "Copied" : "Copy"}</button>
        </span>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-navy">Put the donate form on your website</span>
        <textarea readOnly rows={2} value={snippet} className="rounded-md border border-gray-300 px-3 py-2 font-mono text-xs" />
        <button type="button" onClick={() => copy("snippet", snippet)} className="self-start rounded-md border border-navy px-3 py-2 text-sm font-semibold text-navy">{copied === "snippet" ? "Copied" : "Copy code"}</button>
      </label>
    </section>
  );
}
