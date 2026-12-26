"use client";

import { useEffect, useState } from "react";

export type PickedDonor = { id: string; name: string; email: string | null };

/** Search the organisation's donors by name or email and pick one. */
export default function DonorPicker({ value, onChange, error }: { value: PickedDonor | null; onChange: (d: PickedDonor | null) => void; error?: string }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<PickedDonor[]>([]);
  const [searching, setSearching] = useState(false);
  const [doneFor, setDoneFor] = useState("");

  const active = !value && q.trim().length >= 2;

  useEffect(() => {
    if (!active) return;
    let stale = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/v1/donors?pageSize=8&q=${encodeURIComponent(q.trim())}`, { cache: "no-store" });
        const json = res.ok ? ((await res.json()) as { donors: PickedDonor[] }) : { donors: [] };
        if (!stale) setResults(json.donors);
      } catch {
        if (!stale) setResults([]);
      }
      if (!stale) { setSearching(false); setDoneFor(q.trim()); }
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q, active]);

  const shown = active ? results : [];

  if (value) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-lavender p-3">
        <div>
          <div className="font-semibold text-navy">{value.name}</div>
          <div className="text-sm text-gray-500">{value.email ?? "No email"}</div>
        </div>
        <button type="button" onClick={() => onChange(null)} className="text-sm text-brand underline">Change</button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search by name or email"
        aria-label="Search donors"
        aria-invalid={error ? true : undefined}
        className={"rounded-md border px-3 py-2 focus:outline-2 focus:outline-brand " + (error ? "border-give" : "border-gray-300")}
      />
      {error && <p className="text-sm text-give">{error}</p>}
      {active && searching && <p className="text-sm text-gray-500">Searching...</p>}
      {shown.length > 0 && (
        <ul className="divide-y divide-lavender rounded-md border border-lavender">
          {shown.map((d) => (
            <li key={d.id}>
              <button type="button" onClick={() => onChange(d)} className="flex w-full flex-col items-start gap-0.5 p-3 text-left hover:bg-lavender">
                <span className="font-semibold text-navy">{d.name}</span>
                <span className="text-sm text-gray-500">{d.email ?? "No email"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {active && !searching && doneFor === q.trim() && shown.length === 0 && <p className="text-sm text-gray-500">No donor found. Use &ldquo;New donor&rdquo; above.</p>}
    </div>
  );
}
