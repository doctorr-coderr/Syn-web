import { Suspense } from "react";
import UpgradeCard from "@/components/settings/UpgradeCard";
import { requirePageUser } from "@/server/auth/page";
import { can } from "@/server/permissions";
import { getTier, hasFeature } from "@/server/tiers/features";

// A placeholder until Phase 8. Its job today is the plan check: a Free organisation sees the upgrade card.
async function Content() {
  const user = await requirePageUser();
  if (!hasFeature(await getTier(user.organizationId), "messaging")) {
    return <UpgradeCard feature="messaging" canManagePlan={can(user.role, "billing.manage")} />;
  }
  return <p className="text-gray-600">Messages are coming in a later phase.</p>;
}

export default function MessagesPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">Messages</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <Content />
      </Suspense>
    </div>
  );
}
