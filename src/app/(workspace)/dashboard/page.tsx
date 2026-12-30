import Link from "next/link";
import { Suspense } from "react";
import SourceBadge from "@/components/gifts/SourceBadge";
import { formatDay, plural } from "@/components/reports/format";
import RaisedChart from "@/components/reports/RaisedChart";
import RangeTabs, { RANGE_LABELS } from "@/components/reports/RangeTabs";
import StatTile from "@/components/reports/StatTile";
import { formatCents } from "@/lib/money";
import { requirePageUser } from "@/server/auth/page";
import { can } from "@/server/permissions";
import { dashboardRangeSchema, getDashboard } from "@/server/reports/queries";

type SearchParams = Promise<{ range?: string }>;

async function DashboardContent({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePageUser("report.view");
  const sp = await searchParams;
  // a hand-edited range in the address bar falls back to the default instead of an error page
  const parsed = dashboardRangeSchema.safeParse(sp.range);
  const range = parsed.success ? parsed.data : "30d";
  const d = await getDashboard(user.organizationId, range);

  if (!d.hasGifts) {
    return (
      <section className="flex max-w-xl flex-col items-start gap-3 rounded-lg border border-lavender bg-lavender/30 p-6">
        <h2 className="text-xl font-semibold text-navy">No gifts yet</h2>
        <p>
          When donors give online, or your team records a gift received by cash, cheque or Zelle, the totals and the chart will appear here.
        </p>
        <div className="flex flex-wrap gap-3">
          {can(user.role, "gift.record_offline") && (
            <Link href="/gifts/new" className="rounded-md bg-give px-4 py-2 font-semibold text-white hover:opacity-90">
              Record a gift
            </Link>
          )}
          <Link href="/campaigns" className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender">
            See your campaigns
          </Link>
        </div>
      </section>
    );
  }

  const unit = d.granularity === "day" ? "day" : "month";
  const biggestSource = Math.max(1, ...d.bySource.map((s) => s.raisedCents));

  return (
    <>
      <RangeTabs active={range} />

      <section aria-label="Totals" className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <div className="col-span-2 md:col-span-1">
          <StatTile large label={`Raised, ${RANGE_LABELS[range].toLowerCase()}`} value={formatCents(d.totalCents)} hint={d.giftCount === 0 ? "No gifts in this period" : undefined} />
        </div>
        <StatTile label="Gifts" value={d.giftCount.toLocaleString("en-US")} />
        <StatTile label="Average gift" value={formatCents(d.averageCents)} />
        <StatTile label="Donors who gave" value={d.donorCount.toLocaleString("en-US")} />
        <StatTile label="New donors" value={d.newDonorCount.toLocaleString("en-US")} hint="Added in this period" />
        <StatTile label="Kept after fees" value={formatCents(d.netCents)} hint="What reaches your organisation" />
      </section>

      <section aria-labelledby="chart-heading" className="flex flex-col gap-3">
        <h2 id="chart-heading" className="text-lg font-semibold text-navy">Raised per {unit}</h2>
        <RaisedChart series={d.series} granularity={d.granularity} />
      </section>

      <div className="grid gap-6 md:grid-cols-2">
        <section aria-labelledby="source-heading" className="flex flex-col gap-3 rounded-lg border border-lavender p-4">
          <h2 id="source-heading" className="text-lg font-semibold text-navy">Where gifts came from</h2>
          <ul className="flex flex-col gap-3">
            {d.bySource.map((s) => (
              <li key={s.source} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <SourceBadge source={s.source} />
                  <span>
                    <span className="font-semibold text-navy">{formatCents(s.raisedCents)}</span>
                    <span className="text-gray-500"> · {plural(s.giftCount, "gift")}</span>
                  </span>
                </div>
                <div className="h-2 rounded-full bg-lavender/60" aria-hidden="true">
                  <div className="h-2 rounded-full bg-brand" style={{ width: `${Math.round((s.raisedCents / biggestSource) * 100)}%` }} />
                </div>
              </li>
            ))}
          </ul>
          <p className="border-t border-lavender pt-3 text-sm text-gray-600">
            Fees on online gifts: <span className="font-semibold text-navy">{formatCents(d.fees.totalCents)}</span> (platform fee{" "}
            {formatCents(d.fees.platformCents)}, card processing {formatCents(d.fees.processingCents)}). Offline and imported gifts have no fees.
          </p>
        </section>

        <section aria-labelledby="campaigns-heading" className="flex flex-col gap-3 rounded-lg border border-lavender p-4">
          <h2 id="campaigns-heading" className="text-lg font-semibold text-navy">Top campaigns</h2>
          {d.topCampaigns.length === 0 ? (
            <p className="text-gray-500">No campaign gifts in this period.</p>
          ) : (
            <ol className="flex flex-col divide-y divide-lavender">
              {d.topCampaigns.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                  <Link href={`/campaigns/${c.id}`} className="min-w-0 truncate font-medium text-navy underline-offset-2 hover:underline">{c.title}</Link>
                  <span className="shrink-0 text-sm">
                    <span className="font-semibold text-navy">{formatCents(c.raisedCents)}</span>
                    <span className="text-gray-500"> · {plural(c.giftCount, "gift")}</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <section aria-labelledby="recent-heading" className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="recent-heading" className="text-lg font-semibold text-navy">Recent gifts</h2>
          <Link href="/reports/gifts" className="text-sm text-brand underline">All gifts report</Link>
        </div>
        {d.recentGifts.length === 0 ? (
          <p className="text-gray-500">No gifts in this period.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-lavender rounded-lg border border-lavender">
            {d.recentGifts.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="flex min-w-0 flex-col">
                  <Link href={`/gifts/${g.id}`} className="font-semibold text-navy underline-offset-2 hover:underline">{formatCents(g.amountCents)}</Link>
                  <span className="truncate text-sm text-gray-500">{g.donorName ?? "Donor not recorded"}{g.campaignTitle ? ` · ${g.campaignTitle}` : ""}</span>
                </div>
                <div className="flex items-center gap-3 text-sm text-gray-500">
                  <SourceBadge source={g.source} />
                  <span>{formatDay(g.date)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export default function DashboardPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">Dashboard</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <DashboardContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
