// The public campaign page: anyone can open it, no sign-in.
//
// The database lookup is cached for 60 seconds under the tag "campaign:<slug>". Staff changes call
// revalidateTag (see src/server/campaigns/cache.ts), so a publish, edit or archive shows on the very
// next visit. The cached function only returns data (a campaign or null); notFound() is called
// outside it, and the slug is read from `params` outside it and passed in as an argument.
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { notFound } from "next/navigation";
import { campaignTag } from "@/server/campaigns/cache";
import { getPublishedCampaignBySlug, progressFor } from "@/server/campaigns/campaigns";
import { formatCents } from "@/lib/money";

async function getCampaignCached(slug: string) {
  "use cache";
  cacheLife({ revalidate: 60 });
  cacheTag(campaignTag(slug));
  return getPublishedCampaignBySlug(slug);
}

// One sample address that is not a valid slug (so it never touches the database). It lets Next.js
// treat `params` as known at build time, which means the lookup below happens BEFORE any HTML is
// sent, and an unknown, draft or archived campaign can answer a real 404 status.
export function generateStaticParams() {
  return [{ slug: "_build" }];
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const campaign = await getCampaignCached(slug);
  return campaign
    ? { title: `${campaign.title} | ${campaign.organizationName}`, description: campaign.story.slice(0, 160) }
    : { title: "Campaign not found" };
}

export default async function CampaignPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const campaign = await getCampaignCached(slug);
  if (!campaign) notFound();

  const progress = progressFor(campaign.goalCents); // Phase 4 fills in real totals from the gifts table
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
            </p>
          </>
        ) : (
          <p className="text-sm text-navy"><strong>{formatCents(progress.raisedCents)}</strong> raised so far</p>
        )}
      </section>

      <div className="whitespace-pre-line text-base leading-relaxed">{campaign.story}</div>

      <section aria-label="Give" className="flex flex-col gap-4 rounded-lg border border-lavender p-4">
        <h2 className="text-lg font-semibold">Choose an amount</h2>
        <ul className="flex flex-wrap gap-2">
          {campaign.suggestedAmountsCents.map((cents) => (
            <li key={cents} className="rounded-md border border-brand px-4 py-2 font-semibold text-navy">
              {formatCents(cents)}
            </li>
          ))}
        </ul>
        <button type="button" disabled className="w-full rounded-md bg-give px-4 py-3 text-lg font-semibold text-white opacity-60">
          Donate
        </button>
        <p className="text-center text-sm text-gray-500">Payments are coming soon</p>
      </section>
    </main>
  );
}
