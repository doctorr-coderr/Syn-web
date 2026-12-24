import Link from "next/link";
import { Suspense } from "react";
import StatusBadge from "@/components/campaigns/StatusBadge";
import { formatCents } from "@/lib/money";
import { requirePageUser } from "@/server/auth/page";
import { listCampaigns } from "@/server/campaigns/campaigns";
import { can } from "@/server/permissions";

async function CampaignList() {
  const user = await requirePageUser("campaign.view");
  const campaigns = await listCampaigns(user.organizationId);
  const canEdit = can(user.role, "campaign.edit");

  return (
    <>
      {canEdit && (
        <Link href="/campaigns/new" className="w-fit rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">
          New campaign
        </Link>
      )}
      {campaigns.length === 0 ? (
        <p className="text-gray-500">No campaigns yet.{canEdit ? " Create the first one." : ""}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-lavender rounded-lg border border-lavender">
          {campaigns.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex flex-col gap-1">
                <Link href={`/campaigns/${c.id}`} className="font-semibold text-navy underline-offset-2 hover:underline">{c.title}</Link>
                <span className="text-sm text-gray-500">
                  {c.goalCents > 0 ? `Goal ${formatCents(c.goalCents)}` : "No goal"}
                </span>
              </div>
              <div className="flex items-center gap-4">
                {c.status === "published" && (
                  <Link href={`/c/${c.slug}`} target="_blank" className="text-sm text-brand underline">View public page</Link>
                )}
                <StatusBadge status={c.status} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function CampaignsPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Campaigns</h1>
        <p className="mt-1 text-sm text-gray-500">Each published campaign has its own public page where people can give.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <CampaignList />
      </Suspense>
    </div>
  );
}
