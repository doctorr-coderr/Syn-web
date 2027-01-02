import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import CampaignActions from "@/components/campaigns/CampaignActions";
import SharePanel from "@/components/campaigns/SharePanel";
import CampaignForm from "@/components/campaigns/CampaignForm";
import StatusBadge from "@/components/campaigns/StatusBadge";
import { requirePageUser } from "@/server/auth/page";
import { getCampaign } from "@/server/campaigns/campaigns";
import { NotFoundError } from "@/server/http/errors";
import { parseId } from "@/server/http/ids";

async function EditCampaign({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser("campaign.edit");
  const { id: rawId } = await params;
  let campaign;
  try {
    campaign = await getCampaign(user.organizationId, parseId(rawId, "Campaign"));
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">{campaign.title}</h1>
        <StatusBadge status={campaign.status} />
        {campaign.status === "published" && (
          <Link href={`/c/${campaign.slug}`} target="_blank" className="text-sm text-brand underline">View public page</Link>
        )}
      </div>
      <CampaignActions id={campaign.id} status={campaign.status} />
      {campaign.status === "published" && <SharePanel slug={campaign.slug} />}
      <CampaignForm
        // a new key after each save makes the boxes show what was really stored
        key={campaign.updatedAt.toISOString()}
        initial={{
          id: campaign.id,
          title: campaign.title,
          story: campaign.story,
          slug: campaign.slug,
          goalCents: campaign.goalCents,
          suggestedAmountsCents: campaign.suggestedAmountsCents,
          allowCoverFees: campaign.allowCoverFees,
          slugLocked: campaign.publishedAt !== null,
        }}
      />
    </>
  );
}

export default function EditCampaignPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex flex-col gap-6">
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <EditCampaign params={params} />
      </Suspense>
    </div>
  );
}
