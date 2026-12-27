import Link from "next/link";
import { Suspense } from "react";
import { requirePageUser } from "@/server/auth/page";
import { listImports } from "@/server/importer";

const STATUS: Record<string, string> = { previewed: "Not run", running: "Running", completed: "Completed", failed: "Failed", undone: "Undone" };

async function History() {
  const user = await requirePageUser("import.run");
  const list = await listImports(user.organizationId);
  if (list.length === 0) return <p className="text-gray-500">No imports yet. Bring in a donor list or your past gifts from a spreadsheet.</p>;
  return (
    <ul className="flex flex-col divide-y divide-lavender">
      {list.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div>
            <Link href={`/imports/${i.id}`} className="font-medium text-navy hover:underline">{i.filename}</Link>
            <p className="text-sm text-gray-500">
              {i.kind === "donors" ? "Donors" : "Gifts"} · {i.createdAt.toISOString().slice(0, 10)} · {i.createdCount} added, {i.updatedCount} filled in, {i.skippedCount} skipped, {i.errorCount} problems
            </p>
          </div>
          <span className="rounded-full bg-lavender px-2 py-0.5 text-xs font-medium text-navy">{STATUS[i.status] ?? i.status}</span>
        </li>
      ))}
    </ul>
  );
}

export default function ImportsPage() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Import</h1>
          <p className="mt-1 text-sm text-gray-500">Bring donors and past gifts in from a spreadsheet. You see a preview first and can undo afterwards.</p>
        </div>
        <Link href="/imports/new" className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">New import</Link>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <History />
      </Suspense>
    </div>
  );
}
