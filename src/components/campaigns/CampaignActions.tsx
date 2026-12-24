"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/lib/api";

type Props = { id: string; status: "draft" | "published" | "archived" };

/** Publish and archive buttons. Archiving takes the public page offline on the very next visit. */
export default function CampaignActions({ id, status }: Props) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<{ message: string; fields: Record<string, string> } | null>(null);

  async function run(action: "publish" | "archive") {
    setPending(true);
    setProblem(null);
    const result = await postJson(`/api/v1/campaigns/${id}/${action}`);
    setPending(false);
    if (!result.ok) {
      setProblem({ message: result.error.message, fields: result.error.fields });
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        {status !== "published" && (
          <button type="button" disabled={pending} onClick={() => run("publish")}
            className="rounded-md bg-give px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-60">
            {status === "archived" ? "Publish again" : "Publish"}
          </button>
        )}
        {status === "published" && (
          <button type="button" disabled={pending} onClick={() => run("archive")}
            className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender disabled:opacity-60">
            Take offline (archive)
          </button>
        )}
      </div>
      {problem && (
        <div role="alert" className="text-sm text-give">
          <p>{problem.message}</p>
          <ul className="list-disc pl-5">
            {Object.values(problem.fields).map((m) => <li key={m}>{m}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
