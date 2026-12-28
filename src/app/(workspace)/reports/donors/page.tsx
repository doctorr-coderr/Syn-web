import Link from "next/link";
import { Suspense } from "react";
import { formatDay } from "@/components/reports/format";
import Pager from "@/components/reports/Pager";
import { formatCents } from "@/lib/money";
import { requirePageUser } from "@/server/auth/page";
import { can } from "@/server/permissions";
import { donorsReport, EXPORT_ROW_LIMIT } from "@/server/reports/queries";

type SearchParams = Promise<Record<string, string | undefined>>;
const FILTERS = ["q", "lapsed", "sort", "dir"] as const;

async function DonorsReport({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePageUser("report.view");
  const sp = await searchParams;
  const filters = Object.fromEntries(FILTERS.map((k) => [k, sp[k] ?? ""]));
  const attempt = await donorsReport(user.organizationId, { ...filters, page: sp.page ?? 1 }).then((r) => ({ r, ignored: false })).catch(() => null);
  const { r, ignored } = attempt ?? { r: await donorsReport(user.organizationId), ignored: true };
  const active = ignored ? {} : Object.fromEntries(FILTERS.filter((k) => sp[k]).map((k) => [k, sp[k]!]));
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const canExport = can(user.role, "donor.export");

  const qs = (extra: Record<string, string> = {}) => {
    const s = new URLSearchParams({ ...active, ...extra } as Record<string, string>).toString();
    return s ? `?${s}` : "";
  };
  const input = "rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand";
  const label = "text-sm font-medium text-navy";

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form action="/reports/donors" className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="q" className={label}>Name or email</label>
            <input id="q" name="q" type="search" defaultValue={active.q ?? ""} className={input} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="sort" className={label}>Sort by</label>
            <select id="sort" name="sort" defaultValue={active.sort ?? "total"} className={input}>
              <option value="total">Total given</option>
              <option value="gifts">Number of gifts</option>
              <option value="last">Last gift</option>
              <option value="first">First gift</option>
              <option value="name">Name</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="dir" className={label}>Order</label>
            <select id="dir" name="dir" defaultValue={active.dir ?? ""} className={input}>
              <option value="">Default</option>
              <option value="desc">High to low</option>
              <option value="asc">Low to high</option>
            </select>
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input type="checkbox" name="lapsed" value="1" defaultChecked={active.lapsed === "1" || active.lapsed === "true"} className="h-4 w-4" />
            Lapsed only (gave before, not in the last 12 months)
          </label>
          <button type="submit" className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender">Filter</button>
        </form>
        {canExport && (
          <a href={`/api/v1/reports/donors.csv${qs()}`} className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">
            Download CSV
          </a>
        )}
      </div>

      {ignored && <p role="status" className="text-sm text-give">Some filters in the address were not valid and were ignored.</p>}
      {canExport && r.total > EXPORT_ROW_LIMIT && (
        <p role="status" className="text-sm text-give">A download holds the first {EXPORT_ROW_LIMIT.toLocaleString("en-US")} of {r.total.toLocaleString("en-US")} donors.</p>
      )}
      <p className="text-sm text-gray-600">{r.total.toLocaleString("en-US")} {r.total === 1 ? "donor" : "donors"}</p>

      {r.rows.length === 0 ? (
        <p className="text-gray-500">No donors match.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-lavender">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <caption className="sr-only">Donors with their giving</caption>
            <thead className="bg-lavender/40 text-navy">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">Donor</th>
                <th scope="col" className="px-3 py-2 font-semibold">Tags</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Total given</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Gifts</th>
                <th scope="col" className="px-3 py-2 font-semibold">First gift</th>
                <th scope="col" className="px-3 py-2 font-semibold">Last gift</th>
              </tr>
            </thead>
            <tbody>
              {r.rows.map((d) => (
                <tr key={d.id} className="border-t border-lavender">
                  <td className="px-3 py-2">
                    <Link href={`/donors/${d.id}`} className="font-medium text-navy underline-offset-2 hover:underline">{d.name}</Link>
                    {d.email && <div className="text-gray-500">{d.email}</div>}
                  </td>
                  <td className="px-3 py-2">{d.tags.join(", ")}</td>
                  <td className="px-3 py-2 text-right font-semibold text-navy">{formatCents(d.totalCents)}</td>
                  <td className="px-3 py-2 text-right">{d.giftCount}</td>
                  <td className="whitespace-nowrap px-3 py-2">{d.firstGiftDate ? formatDay(d.firstGiftDate) : ""}</td>
                  <td className="whitespace-nowrap px-3 py-2">{d.lastGiftDate ? formatDay(d.lastGiftDate) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager page={r.page} pages={pages} hrefFor={(p) => `/reports/donors${qs(p > 1 ? { page: String(p) } : {})}`} />
    </>
  );
}

export default function DonorsReportPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/reports" className="text-sm text-brand underline">All reports</Link>
        <h1 className="text-2xl font-bold">Donors report</h1>
        <p className="text-sm text-gray-600">Totals count gifts that succeeded: online, offline and imported.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <DonorsReport searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
