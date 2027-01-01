"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Field from "@/components/forms/Field";
import SubmitButton from "@/components/forms/SubmitButton";
import { sendJson } from "@/lib/api";

export type KeyView = { id: string; name: string; keyPrefix: string; scopes: string[]; lastUsedAt: string | null; revokedAt: string | null; createdAt: string };
type Scope = { value: string; label: string };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "Never");

export default function ApiKeysPanel({ keys, scopes }: { keys: KeyView[]; scopes: Scope[] }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  // The full key is held here only until the person leaves or dismisses it. It is never stored anywhere else.
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function onCreate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setMessage(""); setFields({}); setPending(true);
    const result = await sendJson<{ key: string }>("POST", "/api/v1/org/api-keys", {
      name: String(form.get("name") ?? ""),
      scopes: form.getAll("scopes").map(String),
    });
    setPending(false);
    if (!result.ok) { setFields(result.error.fields); setMessage(result.error.message); return; }
    setNewKey(result.data.key);
    setCopied(false);
    e.currentTarget.reset();
    router.refresh();
  }

  async function onRevoke(k: KeyView) {
    if (!window.confirm(`Revoke "${k.name}"? Anything using it stops working straight away.`)) return;
    setMessage("");
    const result = await sendJson("DELETE", `/api/v1/org/api-keys/${k.id}`);
    if (!result.ok) { setMessage(result.error.message); return; }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-8">
      {newKey && (
        <section role="status" aria-labelledby="newkey-title" className="flex flex-col gap-3 rounded-lg border-2 border-navy bg-lavender/30 p-5">
          <h2 id="newkey-title" className="text-lg font-semibold text-navy">Copy your key now</h2>
          <p className="text-sm text-gray-700">This is the only time it is shown. Syn keeps only a scrambled copy, so it cannot be shown again. If you lose it, revoke it and make a new one.</p>
          <code className="break-all rounded-md bg-white p-3 text-sm text-navy" data-testid="new-key">{newKey}</code>
          <div className="flex gap-2">
            <button type="button" className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90"
              onClick={async () => { try { await navigator.clipboard.writeText(newKey); setCopied(true); } catch { setCopied(false); } }}>
              {copied ? "Copied" : "Copy key"}
            </button>
            <button type="button" className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender" onClick={() => setNewKey(null)}>
              I have saved it
            </button>
          </div>
        </section>
      )}

      <section className="flex max-w-xl flex-col gap-3 rounded-lg border border-lavender p-5">
        <h2 className="text-lg font-semibold text-navy">Create a key</h2>
        <form onSubmit={onCreate} className="flex flex-col gap-4" noValidate>
          <Field label="Name" name="name" maxLength={60} placeholder="For example: Mailing list tool" error={fields.name} />
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium text-navy">What this key may do</legend>
            {scopes.map((s) => (
              <label key={s.value} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="scopes" value={s.value} className="h-4 w-4" /> {s.label} <span className="text-gray-500">({s.value})</span>
              </label>
            ))}
            {(fields.scopes ?? fields["scopes.0"]) && <p className="text-sm text-give">{fields.scopes ?? fields["scopes.0"]}</p>}
          </fieldset>
          {message && Object.keys(fields).length === 0 && <p role="alert" className="text-sm text-give">{message}</p>}
          <SubmitButton pending={pending}>Create key</SubmitButton>
        </form>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold text-navy">Your keys</h2>
        {keys.length === 0 ? <p className="text-gray-500">No keys yet.</p> : (
          <div className="overflow-x-auto rounded-lg border border-lavender">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <caption className="sr-only">API keys, newest first</caption>
              <thead className="bg-lavender/40 text-navy">
                <tr>
                  <th scope="col" className="px-3 py-2 font-semibold">Name</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Key starts with</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Permissions</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Last used</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id} className="border-t border-lavender">
                    <td className="px-3 py-2 font-medium text-navy">{k.name}</td>
                    <td className="px-3 py-2"><code>{k.keyPrefix}…</code></td>
                    <td className="px-3 py-2">{k.scopes.join(", ")}</td>
                    <td className="whitespace-nowrap px-3 py-2">{when(k.lastUsedAt)}</td>
                    <td className="px-3 py-2">
                      {k.revokedAt ? <span className="text-gray-500">Revoked {when(k.revokedAt)}</span> : (
                        <button type="button" onClick={() => onRevoke(k)} className="rounded-md border border-give px-3 py-1 text-sm font-semibold text-give hover:bg-give/10">Revoke</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
