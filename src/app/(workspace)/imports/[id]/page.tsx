import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import UndoImportButton from "@/components/imports/UndoImportButton";
import { requirePageUser } from "@/server/auth/page";
import { NotFoundError } from "@/server/http/errors";
import { getImport, type ProblemRow } from "@/server/importer";

const STATUS: Record<string, string> = { previewed: "Not run", running: "Running", completed: "Completed", failed: "Failed", undone: "Undone" };

async function Detail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser("import.run");
  const { id } = await params;
  const imp = await getImport(user.organizationId, id).catch((e) => { if (e instanceof NotFoundError) notFound(); throw e; });
  const problems = (imp.errors as ProblemRow[] | null) ?? [];
  const what = imp.kind === "donors" ? "donors" : "gifts";
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/imports" className="text-sm text-brand underline">Back to imports</Link>
        <h1 className="mt-2 text-2xl font-bold">{imp.filename}</h1>
        <p className="mt-1 text-sm text-gray-500">
          {what === "donors" ? "Donor list" : "Gift history"} · {imp.createdAt.toISOString().slice(0, 10)} · <span className="font-medium text-navy">{STATUS[imp.status] ?? imp.status}</span>
        </p>
      </div>
      <dl className="grid max-w-xl grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-5">
        {([["Rows", imp.totalRows], ["Added", imp.createdCount], ["Filled in", imp.updatedCount], ["Skipped", imp.skippedCount], ["Problems", imp.errorCount]] as const).map(([k, v]) => (
          <div key={k}><dt className="text-gray-500">{k}</dt><dd className="text-xl font-semibold text-navy">{v}</dd></div>
        ))}
      </dl>
      {imp.status === "undone" && <p className="rounded-md bg-lavender px-3 py-2 text-sm text-navy">This import was undone. Its gifts are voided and no longer count in your totals.</p>}
      {imp.status === "failed" && <p className="rounded-md bg-lavender px-3 py-2 text-sm text-navy">None of the rows could be imported, so nothing was saved.</p>}
      {imp.status === "completed" && <UndoImportButton importId={imp.id} kind={imp.kind as "donors" | "gifts"} />}
      {problems.length > 0 && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-navy">Rows with problems</h2>
            <a href={`/api/v1/imports/${imp.id}/errors.csv`} className="text-sm text-brand underline">Download as CSV</a>
          </div>
          <p className="text-sm text-gray-500">These rows were left out. Row 1 is the heading row of your file.{imp.errorCount > problems.length ? ` Showing the first ${problems.length}.` : ""}</p>
          <table className="w-full max-w-3xl text-left text-sm">
            <thead className="text-gray-500"><tr><th className="py-1 pr-4 font-medium">Row</th><th className="py-1 pr-4 font-medium">Field</th><th className="py-1 font-medium">Problem</th></tr></thead>
            <tbody>{problems.map((p, i) => <tr key={i} className="border-t border-lavender"><td className="py-1.5 pr-4">{p.row}</td><td className="py-1.5 pr-4">{p.field}</td><td className="py-1.5 text-give">{p.message}</td></tr>)}</tbody>
          </table>
        </section>
      )}
    </div>
  );
}

export default function ImportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
      <Detail params={params} />
    </Suspense>
  );
}
