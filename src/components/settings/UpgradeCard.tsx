import Link from "next/link";
import { FEATURE_LABELS, type Feature } from "@/server/tiers/features";

/** Shown instead of a Plus screen on a Free organisation: a friendly card, never an error page. */
export default function UpgradeCard({ feature, canManagePlan }: { feature: Feature; canManagePlan: boolean }) {
  return (
    <section aria-labelledby="upgrade-title" className="flex max-w-xl flex-col gap-3 rounded-lg border border-lavender bg-lavender/30 p-6">
      <span className="w-fit rounded-full bg-lavender px-2.5 py-0.5 text-xs font-semibold text-brand">Plus</span>
      <h2 id="upgrade-title" className="text-lg font-semibold text-navy">{FEATURE_LABELS[feature]} is a Plus feature</h2>
      <p className="text-sm text-gray-700">
        Your organisation is on the Free plan. Switch to Plus to use {FEATURE_LABELS[feature].toLowerCase()}.
      </p>
      {canManagePlan ? (
        <Link href="/settings/plan" className="w-fit rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">See the plans</Link>
      ) : (
        <p className="text-sm text-gray-600">Ask an admin of your organisation to switch the plan.</p>
      )}
    </section>
  );
}
