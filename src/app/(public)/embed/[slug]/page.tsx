// The donate form for other websites: /embed/<slug>, shown inside an iframe made by /embed.js.
// No sidebar, no header, no cookies read. Published campaigns only (same lookup as the public page).
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import DonateForm from "@/components/public/DonateForm";
import EmbedResizer from "@/components/public/EmbedResizer";
import { formatCents } from "@/lib/money";
import { getCampaignCached } from "@/server/campaigns/cached";

export const instant = false;

export function generateStaticParams() {
  return [{ slug: "_build" }];
}

export const metadata: Metadata = { title: "Donate", robots: { index: false } };

export default async function EmbedPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const view = await getCampaignCached(slug);
  if (!view) notFound();
  const { campaign, progress } = view;
  const percent = progress.goalCents > 0 ? Math.min(100, Math.floor((progress.raisedCents * 100) / progress.goalCents)) : 0;

  return (
    <main className="flex flex-col gap-4 bg-white p-4">
      <h1 className="text-xl font-bold leading-tight text-navy">{campaign.title}</h1>
      {campaign.goalCents > 0 && (
        <div className="flex flex-col gap-1">
          <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Fundraising progress" className="h-2.5 w-full overflow-hidden rounded-full bg-lavender">
            <div className="h-full bg-brand" style={{ width: `${percent}%` }} />
          </div>
          <p className="text-sm text-navy"><strong>{formatCents(progress.raisedCents)}</strong> raised of {formatCents(campaign.goalCents)}</p>
        </div>
      )}
      <DonateForm slug={campaign.slug} suggestedAmountsCents={campaign.suggestedAmountsCents} allowCoverFees={campaign.allowCoverFees} recurringEnabled={campaign.recurringEnabled} embedded />
      <EmbedResizer slug={campaign.slug} />
    </main>
  );
}
