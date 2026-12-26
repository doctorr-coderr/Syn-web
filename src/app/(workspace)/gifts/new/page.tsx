import { Suspense } from "react";
import OfflineGiftForm from "@/components/gifts/OfflineGiftForm";
import { requirePageUser } from "@/server/auth/page";
import { listCampaigns } from "@/server/campaigns/campaigns";

async function NewGift() {
  const user = await requirePageUser("gift.record_offline");
  const campaigns = (await listCampaigns(user.organizationId)).filter((c) => c.status !== "archived");
  const today = new Date().toISOString().slice(0, 10); // safe: requirePageUser already made this request-time
  return <OfflineGiftForm campaigns={campaigns.map((c) => ({ id: c.id, title: c.title }))} today={today} />;
}

export default function NewGiftPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Record offline gift</h1>
        <p className="mt-1 text-sm text-gray-500">For a gift that arrived outside Syn: cash, cheque, Zelle or a bank transfer. No fee applies.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <NewGift />
      </Suspense>
    </div>
  );
}
