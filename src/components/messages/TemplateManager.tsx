"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/api";
import { PLACEHOLDERS } from "@/server/messaging/template";

type Template = { id: string; name: string; subject: string; body: string };
const input = "rounded-md border border-gray-300 px-3 py-2 text-base focus:outline-2 focus:outline-brand";

function TemplateForm({ initial, onDone, canWrite }: { initial: Template | null; onDone: () => void; canWrite: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { name: String(f.get("name") ?? ""), subject: String(f.get("subject") ?? ""), body: String(f.get("body") ?? "") };
    setPending(true); setErrors({}); setMessage("");
    const res = initial ? await sendJson("PATCH", `/api/v1/messages/templates/${initial.id}`, body) : await sendJson("POST", "/api/v1/messages/templates", body);
    setPending(false);
    if (!res.ok) { setErrors(res.error.fields); setMessage(res.error.message); return; }
    router.refresh();
    onDone();
  }

  async function remove() {
    if (!initial) return;
    setPending(true);
    const res = await sendJson("DELETE", `/api/v1/messages/templates/${initial.id}`);
    setPending(false);
    if (!res.ok) { setMessage(res.error.message); return; }
    router.refresh();
    onDone();
  }

  const field = (name: keyof Template, label: string, rows?: number) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-navy">{label}</span>
      {rows ? <textarea name={name} defaultValue={initial?.[name] ?? ""} rows={rows} required className={input} /> : <input name={name} defaultValue={initial?.[name] ?? ""} required className={input} />}
      {errors[name] && <span role="alert" className="text-give">{errors[name]}</span>}
    </label>
  );

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-lg border border-lavender p-4">
      {field("name", "Template name")}
      {field("subject", "Subject")}
      {field("body", "Message", 7)}
      <p className="text-sm text-gray-500">Placeholders: {PLACEHOLDERS.map((p) => `{{${p}}}`).join(", ")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending || !canWrite} className="rounded-md bg-navy px-4 py-2 font-semibold text-white disabled:opacity-60">{pending ? "Saving..." : "Save template"}</button>
        <button type="button" onClick={onDone} disabled={pending} className="text-sm text-brand underline">Cancel</button>
        {initial && <button type="button" onClick={remove} disabled={pending} className="ml-auto text-sm text-give underline">Delete</button>}
      </div>
      {message && <p role="alert" className="text-sm text-give">{message}</p>}
    </form>
  );
}

export default function TemplateManager({ templates, canWrite }: { templates: Template[]; canWrite: boolean }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {editing === "new" ? <TemplateForm initial={null} onDone={() => setEditing(null)} canWrite={canWrite} /> : (
        <button type="button" onClick={() => setEditing("new")} disabled={!canWrite} className="w-fit rounded-md bg-navy px-4 py-2 font-semibold text-white disabled:opacity-60">New template</button>
      )}
      {templates.length === 0 && editing !== "new" && <p className="text-sm text-gray-500">No templates yet.</p>}
      <ul className="flex flex-col gap-3">
        {templates.map((t) => (
          <li key={t.id}>
            {editing === t.id ? <TemplateForm initial={t} onDone={() => setEditing(null)} canWrite={canWrite} /> : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-lavender p-3">
                <div className="flex min-w-0 flex-col">
                  <span className="font-semibold text-navy">{t.name}</span>
                  <span className="truncate text-sm text-gray-500">{t.subject}</span>
                </div>
                <button type="button" onClick={() => setEditing(t.id)} className="text-sm text-brand underline">Edit</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
