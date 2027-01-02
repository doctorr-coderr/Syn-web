import Link from "next/link";
import { Suspense } from "react";
import SourceBadge from "@/components/gifts/SourceBadge";
import { formatCents } from "@/lib/money";
import { requirePageUser } from "@/server/auth/page";
import { listCampaigns } from "@/server/campaigns/campaigns";
import { listGifts } from "@/server/gifts/queries";
import { can } from "@/server/permissions";

type SearchParams = Promise<{ source?: string; status?: string; campaignId?: string; page?: string }>;

async function GiftList({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePageUser("gift.view");
  const sp = await searchParams;
  const filters = { source: sp.source || undefined, status: sp.status || undefined, campaignId: sp.campaignId || undefined, page: sp.page ?? 1 };
  const [list, campaigns] = await Promise.all([
    // a hand-edited bad filter in the address bar falls back to the plain list instead of an error page
    listGifts(user.organizationId, filters).catch(() => listGifts(user.organizationId)),
    listCampaigns(user.organizationId),
  ]);
  const canRecord = can(user.role, "gift.record_offline");
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const link = (page: number) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ source: sp.source, status: sp.status, campaignId: sp.campaignId })) if (v) p.set(k, v);
    if (page > 1) p.set("page", String(page));
    const s = p.toString();
    return s ? `/gifts?${s}` : "/gifts";
  };
  const select = "rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand";

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form action="/gifts" className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="source" className="text-sm font-medium text-navy">Type</label>
            <select id="source" name="source" defaultValue={sp.source ?? ""} className={select}>
              <option value="">Online and offline</option><option value="online">Online</option><option value="offline">Offline</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="status" className="text-sm font-medium text-navy">Status</label>
            <select id="status" name="status" defaultValue={sp.status ?? ""} className={select}>
              <option value="">Counted and voided</option>
              {["succeeded", "refunded", "voided", "pending", "failed", "expired"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="campaignId" className="text-sm font-medium text-navy">Campaign</label>
            <select id="campaignId" name="campaignId" defaultValue={sp.campaignId ?? ""} className={select}>
              <option value="">All</option>
              {campaigns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </div>
          <button type="submit" className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender">Filter</button>
        </form>
        <Link href="/gifts/recurring" className="text-sm text-brand underline">Recurring gifts</Link>
        {canRecord && (
          <Link href="/gifts/new" className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">Record offline gift</Link>
        )}
      </div>

      {list.gifts.length === 0 ? (
        <p className="text-gray-500">No gifts match.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-lavender rounded-lg border border-lavender">
          {list.gifts.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex flex-col gap-1">
                <Link href={`/gifts/${g.id}`} className="font-semibold text-navy underline-offset-2 hover:underline">{formatCents(g.amountCents)}</Link>
                <span className="text-sm text-gray-500">{g.donorName ?? "Donor not recorded"}{g.campaignTitle ? ` · ${g.campaignTitle}` : ""}</span>
              </div>
              <div className="flex items-center gap-3 text-sm text-gray-500">
                <SourceBadge source={g.source} />
                {g.status !== "succeeded" && <span className="rounded-full bg-lavender px-2 py-0.5 text-xs text-navy">{g.status}</span>}
                <span>{g.date.toLocaleDateString("en-US", { timeZone: "UTC" })}</span>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between text-sm text-gray-500">
        <span>{list.total} {list.total === 1 ? "gift" : "gifts"}</span>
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

export default function GiftsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Gifts</h1>
        <p className="mt-1 text-sm text-gray-500">Online gifts from campaign pages and offline gifts recorded by your team.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <GiftList searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
