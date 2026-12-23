"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendJson } from "@/lib/api";
import { ROLE_LABELS, type RoleName } from "./roles";

export type PendingInvite = { id: string; email: string; role: RoleName; expiresAt: string };

export default function PendingInvites({ invites }: { invites: PendingInvite[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function revoke(id: string) {
    setBusy(id);
    setError("");
    const result = await sendJson("DELETE", `/api/v1/team/invitations/${id}`);
    setBusy(null);
    if (!result.ok) setError(result.error.message);
    router.refresh();
  }

  return (
    <section aria-labelledby="pending-heading" className="flex flex-col gap-3">
      <h2 id="pending-heading" className="text-lg font-semibold">
        Pending invitations
      </h2>
      {error && (
        <p role="alert" className="text-sm text-give">
          {error}
        </p>
      )}
      {invites.length === 0 ? (
        <p className="text-sm text-gray-500">No pending invitations.</p>
      ) : (
        <ul className="divide-y divide-lavender rounded-lg border border-lavender">
          {invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-foreground">{i.email}</p>
                <p className="text-xs text-gray-500">
                  {ROLE_LABELS[i.role].name}, expires {new Date(i.expiresAt).toLocaleDateString("en-GB")}
                </p>
              </div>
              <button
                type="button"
                disabled={busy === i.id}
                onClick={() => revoke(i.id)}
                className="rounded-md border border-lavender px-3 py-1 text-sm text-give hover:bg-lavender/50 disabled:opacity-60"
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
