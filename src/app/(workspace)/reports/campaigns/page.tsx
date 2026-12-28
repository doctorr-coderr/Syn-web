import Link from "next/link";
import { Suspense } from "react";
import { formatCents } from "@/lib/money";
import { requirePageUser } from "@/server/auth/page";
import { campaignsReport } from "@/server/reports/queries";

async function CampaignsReport() {
  const user = await requirePageUser("report.view");
  const { rows } = await campaignsReport(user.organizationId);

  return (
    <>
      <div className="flex justify-end">
        <a href="/api/v1/reports/campaigns.csv" className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">Download CSV</a>
      </div>
      {rows.length === 0 ? (
        <p className="text-gray-500">
          No campaigns yet. <Link href="/campaigns/new" className="text-brand underline">Create one</Link>.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-lavender">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <caption className="sr-only">Campaigns with their goal and amount raised</caption>
            <thead className="bg-lavender/40 text-navy">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">Campaign</th>
                <th scope="col" className="px-3 py-2 font-semibold">Status</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Goal</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Raised</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Of goal</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Gifts</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className="border-t border-lavender">
                  <td className="px-3 py-2"><Link href={`/campaigns/${c.id}`} className="font-medium text-navy underline-offset-2 hover:underline">{c.title}</Link></td>
                  <td className="px-3 py-2 capitalize">{c.status}</td>
                  <td className="px-3 py-2 text-right">{c.goalCents > 0 ? formatCents(c.goalCents) : <span className="text-gray-500">No goal</span>}</td>
                  <td className="px-3 py-2 text-right font-semibold text-navy">{formatCents(c.raisedCents)}</td>
                  <td className="px-3 py-2 text-right">{c.percent === null ? "" : `${c.percent}%`}</td>
                  <td className="px-3 py-2 text-right">{c.giftCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default function CampaignsReportPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/reports" className="text-sm text-brand underline">All reports</Link>
        <h1 className="text-2xl font-bold">Campaigns report</h1>
        <p className="text-sm text-gray-600">Raised counts gifts that succeeded, the same number as each campaign page.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <CampaignsReport />
      </Suspense>
    </div>
  );
}
