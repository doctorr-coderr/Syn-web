import { Suspense } from "react";
import ApiKeysPanel from "@/components/settings/ApiKeysPanel";
import UpgradeCard from "@/components/settings/UpgradeCard";
import { requirePageUser } from "@/server/auth/page";
import { listApiKeys, SCOPE_LABELS } from "@/server/apikeys/keys";
import { apiKeyScopes } from "@/server/db/schema";
import { can } from "@/server/permissions";
import { getTier, hasFeature } from "@/server/tiers/features";

async function ApiContent() {
  const user = await requirePageUser("api_key.manage");
  if (!hasFeature(await getTier(user.organizationId), "api")) {
    return <UpgradeCard feature="api" canManagePlan={can(user.role, "billing.manage")} />;
  }
  const keys = await listApiKeys(user.organizationId);
  return (
    <>
      <section className="max-w-2xl rounded-lg bg-lavender/40 p-4 text-sm">
        <p className="font-medium text-navy">Using a key</p>
        <p className="mt-1">Send it in a header. Example (replace the key and the address of your Syn site):</p>
        <pre className="mt-2 overflow-x-auto rounded-md bg-white p-3 text-xs">{`curl -H "Authorization: Bearer syn_live_YOUR_KEY" \\\n  "${process.env.APP_URL ?? "https://your-syn-site"}/api/v1/open/donors"`}</pre>
        <p className="mt-2 text-gray-600">Limit: 60 requests a minute per key.</p>
      </section>
      <ApiKeysPanel
        scopes={apiKeyScopes.map((value) => ({ value, label: SCOPE_LABELS[value] }))}
        keys={keys.map((k) => ({ ...k, lastUsedAt: k.lastUsedAt?.toISOString() ?? null, revokedAt: k.revokedAt?.toISOString() ?? null, createdAt: k.createdAt.toISOString() }))}
      />
    </>
  );
}

export default function ApiSettingsPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">API keys</h1>
        <p className="mt-1 text-sm text-gray-500">Let other tools read and add your donors. Keep keys secret: anyone with a key can use it.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <ApiContent />
      </Suspense>
    </div>
  );
}
