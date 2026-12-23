"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson, sendJson } from "@/lib/api";
import { ROLE_LABELS, ROLES, type RoleName } from "./roles";

export type Member = { id: string; email: string; role: RoleName; status: "active" | "invited" | "deactivated" };

export default function MemberList({ members, currentUserId }: { members: Member[]; currentUserId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function run(id: string, call: () => ReturnType<typeof postJson>) {
    setBusy(id);
    setError("");
    const result = await call();
    setBusy(null);
    if (!result.ok) setError(result.error.message);
    router.refresh();
  }

  return (
    <section aria-labelledby="members-heading" className="flex flex-col gap-3">
      <h2 id="members-heading" className="text-lg font-semibold">
        Team members
      </h2>
      {error && (
        <p role="alert" className="text-sm text-give">
          {error}
        </p>
      )}
      <ul className="divide-y divide-lavender rounded-lg border border-lavender">
        {members.map((m) => {
          const isSelf = m.id === currentUserId;
          const inactive = m.status === "deactivated";
          return (
            <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-foreground">
                  {m.email}
                  {isSelf && <span className="ml-2 text-xs text-gray-500">(you)</span>}
                </p>
                {inactive && <p className="text-xs text-gray-500">Deactivated</p>}
              </div>
              <label className="sr-only" htmlFor={`role-${m.id}`}>
                Role for {m.email}
              </label>
              <select
                id={`role-${m.id}`}
                value={m.role}
                disabled={busy === m.id}
                onChange={(e) => run(m.id, () => sendJson("PATCH", `/api/v1/team/members/${m.id}`, { role: e.target.value }))}
                className="rounded-md border border-gray-300 px-2 py-1 text-sm text-foreground"
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r].name}
                  </option>
                ))}
              </select>
              {!isSelf &&
                (inactive ? (
                  <button
                    type="button"
                    disabled={busy === m.id}
                    onClick={() => run(m.id, () => postJson(`/api/v1/team/members/${m.id}/reactivate`))}
                    className="rounded-md border border-lavender px-3 py-1 text-sm text-brand hover:bg-lavender/50 disabled:opacity-60"
                  >
                    Reactivate
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy === m.id}
                    onClick={() => {
                      if (window.confirm(`Deactivate ${m.email}? They will be signed out straight away.`)) {
                        run(m.id, () => postJson(`/api/v1/team/members/${m.id}/deactivate`));
                      }
                    }}
                    className="rounded-md border border-lavender px-3 py-1 text-sm text-give hover:bg-lavender/50 disabled:opacity-60"
                  >
                    Deactivate
                  </button>
                ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
