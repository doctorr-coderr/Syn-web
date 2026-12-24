import Link from "next/link";
import { Suspense } from "react";
import { requirePageUser } from "@/server/auth/page";
import { listDonors, listTags } from "@/server/crm/donors";
import { can } from "@/server/permissions";

type SearchParams = Promise<{ q?: string; tag?: string; page?: string }>;

async function DonorList({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePageUser("donor.view");
  const sp = await searchParams;
  const [list, tags] = await Promise.all([
    listDonors(user.organizationId, { q: sp.q, tag: sp.tag, page: sp.page ?? 1 }).catch(() =>
      listDonors(user.organizationId), // a bad ?page= or ?q= falls back to the plain list instead of an error page
    ),
    listTags(user.organizationId),
  ]);
  const canEdit = can(user.role, "donor.edit");
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const link = (page: number) => {
    const p = new URLSearchParams();
    if (sp.q) p.set("q", sp.q);
    if (sp.tag) p.set("tag", sp.tag);
    if (page > 1) p.set("page", String(page));
    const s = p.toString();
    return s ? `/donors?${s}` : "/donors";
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form action="/donors" className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="q" className="text-sm font-medium text-navy">Search</label>
            <input id="q" name="q" defaultValue={sp.q ?? ""} placeholder="Name or email"
              className="rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand" />
          </div>
          {tags.length > 0 && (
            <div className="flex flex-col gap-1">
              <label htmlFor="tag" className="text-sm font-medium text-navy">Tag</label>
              <select id="tag" name="tag" defaultValue={sp.tag ?? ""}
                className="rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand">
                <option value="">All</option>
                {tags.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          )}
          <button type="submit" className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender">Search</button>
        </form>
        {canEdit && (
          <Link href="/donors/new" className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">Add donor</Link>
        )}
      </div>

      {list.donors.length === 0 ? (
        <p className="text-gray-500">{sp.q || sp.tag ? "No donors match." : "No donors yet."}{canEdit && !sp.q && !sp.tag ? " Add the first one." : ""}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-lavender rounded-lg border border-lavender">
          {list.donors.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex flex-col gap-1">
                <Link href={`/donors/${d.id}`} className="font-semibold text-navy underline-offset-2 hover:underline">{d.name}</Link>
                <span className="text-sm text-gray-500">{d.email ?? "No email"}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {d.tags.map((t) => <span key={t} className="rounded-full bg-lavender px-2 py-0.5 text-xs text-navy">{t}</span>)}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between text-sm text-gray-500">
        <span>{list.total} {list.total === 1 ? "donor" : "donors"}</span>
        {pages > 1 && (
          <span className="flex items-center gap-4">
            {list.page > 1 && <Link href={link(list.page - 1)} className="text-brand underline">Previous</Link>}
            <span>Page {list.page} of {pages}</span>
            {list.page < pages && <Link href={link(list.page + 1)} className="text-brand underline">Next</Link>}
          </span>
        )}
      </div>
    </>
  );
}

export default function DonorsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Donors</h1>
        <p className="mt-1 text-sm text-gray-500">Everyone who has given, or might.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <DonorList searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
