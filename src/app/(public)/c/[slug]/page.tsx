// The public campaign page: anyone can open it, no sign-in.
//
// The database lookup is cached for 60 seconds under the tag "campaign:<slug>". Staff changes call
// revalidateTag (see src/server/campaigns/cache.ts), so a publish, edit or archive shows on the very
// next visit. The raised total and donor count come from the same cached lookup, so after a gift
// succeeds they can lag by up to 60 seconds (accepted for this release). The cached function only returns data (a campaign or null); notFound() is called
// outside it, and the slug is read from `params` outside it and passed in as an argument.
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { notFound } from "next/navigation";
import { campaignTag } from "@/server/campaigns/cache";
import { getPublicCampaignView } from "@/server/campaigns/campaigns";
import DonateForm from "@/components/public/DonateForm";
import { formatCents } from "@/lib/money";

async function getCampaignCached(slug: string) {
  "use cache";
  cacheLife({ revalidate: 60 });
  cacheTag(campaignTag(slug));
  return getPublicCampaignView(slug);
}

// One sample address that is not a valid slug (so it never touches the database). It lets Next.js
// treat `params` as known at build time, which means the lookup below happens BEFORE any HTML is
// sent, and an unknown, draft or archived campaign can answer a real 404 status.
// Phase 7: the lookup below runs before any HTML is sent (it is a real 404 for an unknown campaign), so this page
// opts out of the instant-navigation shell check. Without it, `next dev` prints a warning on every visit.
export const instant = false;

export function generateStaticParams() {
  return [{ slug: "_build" }];
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const view = await getCampaignCached(slug);
  return view
    ? { title: `${view.campaign.title} | ${view.campaign.organizationName}`, description: view.campaign.story.slice(0, 160) }
    : { title: "Campaign not found" };
}

export default async function CampaignPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const view = await getCampaignCached(slug);
  if (!view) notFound();
  const { campaign, progress } = view;
  const percent = progress.goalCents > 0 ? Math.min(100, Math.floor((progress.raisedCents * 100) / progress.goalCents)) : 0;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col gap-6 px-4 py-8">
      <p className="text-sm font-medium text-brand">{campaign.organizationName}</p>
      <h1 className="text-3xl font-bold leading-tight text-navy">{campaign.title}</h1>

      <section aria-label="Progress" className="flex flex-col gap-2 rounded-lg bg-lavender p-4">
        {campaign.goalCents > 0 ? (
          <>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label="Fundraising progress"
              className="h-3 w-full overflow-hidden rounded-full bg-white"
            >
              <div className="h-full bg-brand" style={{ width: `${percent}%` }} />
            </div>
            <p className="text-sm text-navy">
              <strong>{formatCents(progress.raisedCents)}</strong> raised of {formatCents(campaign.goalCents)} goal
              {progress.donorCount > 0 && <> from {progress.donorCount} {progress.donorCount === 1 ? "donor" : "donors"}</>}
            </p>
          </>
        ) : (
          <p className="text-sm text-navy"><strong>{formatCents(progress.raisedCents)}</strong> raised so far</p>
        )}
      </section>

      <div className="whitespace-pre-line text-base leading-relaxed">{campaign.story}</div>

      <section aria-label="Give" className="rounded-lg border border-lavender p-4">
        <DonateForm slug={campaign.slug} suggestedAmountsCents={campaign.suggestedAmountsCents} allowCoverFees={campaign.allowCoverFees} />
      </section>
    </main>
  );
}
