import { Suspense } from "react";
import CampaignForm from "@/components/campaigns/CampaignForm";
import { requirePageUser } from "@/server/auth/page";

async function NewCampaignForm() {
  await requirePageUser("campaign.edit");
  return <CampaignForm />;
}

export default function NewCampaignPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">New campaign</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <NewCampaignForm />
      </Suspense>
    </div>
  );
}
