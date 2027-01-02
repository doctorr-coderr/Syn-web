import { Suspense } from "react";
import DomainPanel from "@/components/settings/DomainPanel";
import { requirePageUser } from "@/server/auth/page";
import { getDomain } from "@/server/domains";
import { getTier, hasFeature } from "@/server/tiers/features";

async function Domain() {
  const user = await requirePageUser("domain.manage");
  const [tier, domain] = await Promise.all([getTier(user.organizationId), getDomain(user.organizationId)]);
  if (!hasFeature(tier, "custom_domain") && !domain) {
    return (
      <section className="flex max-w-xl flex-col gap-2 rounded-lg border border-lavender p-5" role="status">
        <h2 className="text-lg font-semibold text-navy">Custom domain is a Plus feature</h2>
        <p className="text-sm text-gray-600">Switch your organisation to Plus to show your campaigns on your own domain name.</p>
      </section>
    );
  }
  return <DomainPanel domain={domain} />;
}

export default function DomainPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">Custom domain</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <Domain />
      </Suspense>
    </div>
  );
}
