import Link from "next/link";
import { Suspense } from "react";
import SourceBadge from "@/components/gifts/SourceBadge";
import { formatDay } from "@/components/reports/format";
import Pager from "@/components/reports/Pager";
import { formatCents } from "@/lib/money";
import { requirePageUser } from "@/server/auth/page";
import { listCampaigns } from "@/server/campaigns/campaigns";
import { EXPORT_ROW_LIMIT, giftsReport } from "@/server/reports/queries";

type SearchParams = Promise<Record<string, string | undefined>>;
const FILTERS = ["from", "to", "campaignId", "source", "donorId"] as const;

async function GiftsReport({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePageUser("report.view");
  const sp = await searchParams;
  const filters = Object.fromEntries(FILTERS.map((k) => [k, sp[k] ?? ""]));
  const [campaigns, attempt] = await Promise.all([
    listCampaigns(user.organizationId),
    giftsReport(user.organizationId, { ...filters, page: sp.page ?? 1 }).then((r) => ({ r, ignored: false })).catch(() => null),
  ]);
  // a hand-edited bad filter in the address bar falls back to the plain report, with a note
  const { r, ignored } = attempt ?? { r: await giftsReport(user.organizationId), ignored: true };
  const active = ignored ? {} : Object.fromEntries(FILTERS.filter((k) => sp[k]).map((k) => [k, sp[k]!]));
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));

  const qs = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ ...active, ...extra } as Record<string, string>);
    const s = p.toString();
    return s ? `?${s}` : "";
  };
  const input = "rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand";
  const label = "text-sm font-medium text-navy";

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form action="/reports/gifts" className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="from" className={label}>From</label>
            <input id="from" name="from" type="date" defaultValue={active.from ?? ""} className={input} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="to" className={label}>To</label>
            <input id="to" name="to" type="date" defaultValue={active.to ?? ""} className={input} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="campaignId" className={label}>Campaign</label>
            <select id="campaignId" name="campaignId" defaultValue={active.campaignId ?? ""} className={input}>
              <option value="">All</option>
              {campaigns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="source" className={label}>Type</label>
            <select id="source" name="source" defaultValue={active.source ?? ""} className={input}>
              <option value="">All</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="imported">Imported</option>
            </select>
          </div>
          {active.donorId && <input type="hidden" name="donorId" value={active.donorId} />}
          <button type="submit" className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender">Filter</button>
        </form>
        <a href={`/api/v1/reports/gifts.csv${qs()}`} className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">
          Download CSV
        </a>
      </div>

      {ignored && <p role="status" className="text-sm text-give">Some filters in the address were not valid and were ignored.</p>}
      {r.total > EXPORT_ROW_LIMIT && (
        <p role="status" className="text-sm text-give">
          {r.total.toLocaleString("en-US")} gifts match. A download holds the first {EXPORT_ROW_LIMIT.toLocaleString("en-US")}: narrow the dates to get the rest.
        </p>
      )}

      <section aria-label="Totals for this report" className="flex flex-wrap gap-x-8 gap-y-1 rounded-lg bg-lavender/40 p-4 text-sm">
        <span><span className="text-gray-600">Gifts</span> <span className="font-semibold text-navy">{r.total.toLocaleString("en-US")}</span></span>
        <span><span className="text-gray-600">Amount</span> <span className="font-semibold text-navy">{formatCents(r.totals.amountCents)}</span></span>
        <span><span className="text-gray-600">Fees</span> <span className="font-semibold text-navy">{formatCents(r.totals.feesCents)}</span></span>
        <span><span className="text-gray-600">Net</span> <span className="font-semibold text-navy">{formatCents(r.totals.netCents)}</span></span>
      </section>

      {r.rows.length === 0 ? (
        <p className="text-gray-500">No gifts match.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-lavender">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <caption className="sr-only">Gifts, newest first</caption>
            <thead className="bg-lavender/40 text-navy">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">Date</th>
                <th scope="col" className="px-3 py-2 font-semibold">Donor</th>
                <th scope="col" className="px-3 py-2 font-semibold">Campaign</th>
                <th scope="col" className="px-3 py-2 font-semibold">Type</th>
                <th scope="col" className="px-3 py-2 font-semibold">Method</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Amount</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Fees</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Net</th>
              </tr>
            </thead>
            <tbody>
              {r.rows.map((g) => (
                <tr key={g.id} className="border-t border-lavender">
                  <td className="whitespace-nowrap px-3 py-2">{formatDay(g.date)}</td>
                  <td className="px-3 py-2">{g.donorName ?? <span className="text-gray-500">Not recorded</span>}</td>
                  <td className="px-3 py-2">{g.campaignTitle ?? <span className="text-gray-500">General</span>}</td>
                  <td className="px-3 py-2"><SourceBadge source={g.source} /></td>
                  <td className="px-3 py-2 capitalize">{g.method ? g.method.replace("_", " ") : ""}</td>
                  <td className="px-3 py-2 text-right font-semibold text-navy"><Link href={`/gifts/${g.id}`} className="underline-offset-2 hover:underline">{formatCents(g.amountCents)}</Link></td>
                  <td className="px-3 py-2 text-right">{formatCents(g.feesCents)}</td>
                  <td className="px-3 py-2 text-right">{formatCents(g.netCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager page={r.page} pages={pages} hrefFor={(p) => `/reports/gifts${qs(p > 1 ? { page: String(p) } : {})}`} />
    </>
  );
}

export default function GiftsReportPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/reports" className="text-sm text-brand underline">All reports</Link>
        <h1 className="text-2xl font-bold">Gifts report</h1>
        <p className="text-sm text-gray-600">Gifts that succeeded, newest first. Voided, refunded and unfinished gifts are left out.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <GiftsReport searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
