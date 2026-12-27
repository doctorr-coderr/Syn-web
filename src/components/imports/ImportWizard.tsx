"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";
import { FIELDS, FIELD_LABELS, type ImportKind, type Mapping } from "@/server/importer/mapping";
import type { Preview, PreviewRow } from "@/server/importer";

const OUTCOME: Record<PreviewRow["outcome"], { label: string; style: string }> = {
  create: { label: "Will be added", style: "bg-lavender text-navy" },
  update: { label: "Will be filled in", style: "bg-lavender text-navy" },
  skip: { label: "Skipped", style: "bg-white text-gray-600 border border-gray-300" },
  problem: { label: "Problem", style: "bg-white text-give border border-give" },
};

const GIFT_COLUMNS = ["donor", "amount", "date", "method", "campaign", "note"];
const DONOR_COLUMNS = ["name", "email", "phone", "tags"];

/** Upload a CSV, check the columns, read the preview, then import. Nothing is saved until "Import". */
export default function ImportWizard() {
  const router = useRouter();
  const [kind, setKind] = useState<ImportKind>("donors");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function chooseFile(f: File | undefined) {
    setPreview(null); setMessage("");
    if (!f) { setFile(null); return; }
    if (f.size > 5 * 1024 * 1024) { setFile(null); setMessage("The file is too large. The limit is 5 MB."); return; }
    setFile({ name: f.name, text: await f.text() });
  }

  async function upload() {
    if (!file) { setMessage("Choose a CSV file first."); return; }
    setBusy(true); setMessage("");
    const res = await postJson<Preview>("/api/v1/imports", { kind, filename: file.name, text: file.text });
    setBusy(false);
    if (!res.ok) { setMessage(res.error.message); return; }
    setPreview(res.data); setMapping(res.data.mapping);
  }

  async function changeColumn(header: string, field: string) {
    if (!preview || !file) return;
    const next: Mapping = Object.fromEntries(Object.entries(mapping).filter(([h]) => h !== header));
    for (const [h, f] of Object.entries(next)) if (f === field) delete next[h]; // a field is used by one column only
    if (field) next[header] = field;
    setMapping(next); setBusy(true); setMessage("");
    const res = await postJson<Preview>(`/api/v1/imports/${preview.import.id}/preview`, { text: file.text, mapping: next });
    setBusy(false);
    if (!res.ok) { setMessage(res.error.message); return; }
    setPreview(res.data); setMapping(res.data.mapping);
  }

  async function run() {
    if (!preview || !file) return;
    setBusy(true); setMessage("");
    const res = await postJson(`/api/v1/imports/${preview.import.id}/run`, { text: file.text, mapping });
    if (!res.ok) { setBusy(false); setMessage(res.error.message); return; }
    router.push(`/imports/${preview.import.id}`);
  }

  const counts = preview?.counts;
  const workToDo = (counts?.create ?? 0) + (counts?.update ?? 0);
  const cols = kind === "gifts" ? GIFT_COLUMNS : DONOR_COLUMNS;

  return (
    <div className="flex flex-col gap-6">
      {!preview && (
        <div className="flex max-w-xl flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium text-navy">What is in the file?</legend>
            {([["donors", "A list of donors (name, email, phone, tags)"], ["gifts", "A history of gifts (donor, amount, date, method)"]] as const).map(([k, label]) => (
              <label key={k} className="flex items-center gap-2 text-sm">
                <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} /> {label}
              </label>
            ))}
          </fieldset>
          <div className="flex flex-col gap-1">
            <label htmlFor="csv" className="text-sm font-medium text-navy">CSV file</label>
            <input id="csv" type="file" accept=".csv,text/csv" onChange={(e) => chooseFile(e.target.files?.[0])} className="text-sm" />
            <p className="text-sm text-gray-500">Up to 5,000 rows and 5 MB. In Excel use Save As, then CSV UTF-8. The first row must hold the column headings.</p>
          </div>
          <div>
            <button type="button" onClick={upload} disabled={busy || !file} className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60">
              {busy ? "Reading..." : "Check the file"}
            </button>
          </div>
        </div>
      )}

      {message && <p role="alert" className="text-sm text-give">{message}</p>}

      {preview && (
        <>
          <section aria-labelledby="map-h" className="flex flex-col gap-3">
            <h2 id="map-h" className="text-lg font-semibold text-navy">1. Which column is which?</h2>
            <p className="text-sm text-gray-500">{file?.name}: {preview.import.totalRows} rows. Syn guessed from the headings. Change any column that is wrong; unused columns are ignored.</p>
            <div className="overflow-x-auto">
              <table className="w-full max-w-3xl text-left text-sm">
                <thead className="text-gray-500"><tr><th className="py-1 pr-4 font-medium">Column in your file</th><th className="py-1 pr-4 font-medium">Example</th><th className="py-1 font-medium">Use it as</th></tr></thead>
                <tbody>
                  {preview.headers.map((h, i) => (
                    <tr key={h} className="border-t border-lavender">
                      <td className="py-2 pr-4 text-navy">{h}</td>
                      <td className="py-2 pr-4 text-gray-600">{preview.sample[0]?.[i] || ""}</td>
                      <td className="py-2">
                        <select aria-label={`Use column ${h} as`} value={mapping[h] ?? ""} disabled={busy} onChange={(e) => changeColumn(h, e.target.value)} className="rounded-md border border-gray-300 px-2 py-1">
                          <option value="">Ignore this column</option>
                          {FIELDS[kind].map((f) => <option key={f} value={f}>{FIELD_LABELS[f]}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.mappingError && <p role="alert" className="text-sm text-give">{preview.mappingError}</p>}
          </section>

          {counts && (
            <section aria-labelledby="prev-h" className="flex flex-col gap-3">
              <h2 id="prev-h" className="text-lg font-semibold text-navy">2. What will happen</h2>
              <p className="text-sm">
                <strong>{counts.create}</strong> to add, <strong>{counts.update}</strong> to fill in, <strong>{counts.skip}</strong> skipped,{" "}
                <strong className={counts.problem ? "text-give" : ""}>{counts.problem}</strong> with problems.
              </p>
              {preview.ambiguousDates > 0 && (
                <p className="rounded-md bg-lavender px-3 py-2 text-sm text-navy">
                  {preview.ambiguousDates} dates such as 03/04/2025 could mean March 4 or April 3. Syn reads them <strong>month first</strong> (March 4). Check the dates below.
                </p>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-gray-500">
                    <tr><th className="py-1 pr-3 font-medium">Row</th><th className="py-1 pr-3 font-medium">Result</th>{cols.map((c) => <th key={c} className="py-1 pr-3 font-medium capitalize">{c}</th>)}</tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((r) => (
                      <tr key={r.row} className="border-t border-lavender align-top">
                        <td className="py-2 pr-3 text-gray-500">{r.row}</td>
                        <td className="py-2 pr-3">
                          <span className={"rounded-full px-2 py-0.5 text-xs font-medium " + OUTCOME[r.outcome].style}>{OUTCOME[r.outcome].label}</span>
                          {r.reason && <div className="mt-1 text-xs text-gray-500">{r.reason}</div>}
                        </td>
                        {r.outcome === "problem"
                          ? <td colSpan={cols.length} className="py-2 text-give">{r.problems?.map((p) => p.message).join(" ")}</td>
                          : cols.map((c) => <td key={c} className="py-2 pr-3 text-gray-700">{r.cells[c]}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.import.totalRows > preview.rows.length && <p className="text-sm text-gray-500">Showing the first {preview.rows.length} rows.</p>}
              {counts.problem > 0 && <p className="text-sm text-gray-600">Rows with problems are left out. You can import the good rows now and fix the others in a second file.</p>}
              <div className="flex items-center gap-3">
                <button type="button" onClick={run} disabled={busy || workToDo === 0} className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60">
                  {busy ? "Please wait..." : `Import ${workToDo} ${workToDo === 1 ? "row" : "rows"}`}
                </button>
                {workToDo === 0 && <span className="text-sm text-gray-500">There is nothing new to import.</span>}
                <button type="button" onClick={() => { setPreview(null); setFile(null); setMessage(""); }} className="text-sm text-brand underline">Start over</button>
              </div>
              <p className="text-sm text-gray-500">You can undo an import afterwards from its page.</p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
