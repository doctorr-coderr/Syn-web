import { Suspense } from "react";
import PlanSwitch from "@/components/settings/PlanSwitch";
import { requirePageUser } from "@/server/auth/page";
import { FEATURE_LABELS, FEATURES, getTier } from "@/server/tiers/features";

const BOTH = [
  "One-time online gifts and offline gifts",
  "Receipts",
  "CSV import",
  "Dashboard and reports",
  "Refunds",
  "Audit screen",
  "Embedded giving form",
];

async function PlanContent() {
  const user = await requirePageUser("billing.manage");
  const tier = await getTier(user.organizationId);
  const card = "flex flex-1 flex-col gap-3 rounded-lg border p-5";
  return (
    <>
      <p role="status" className="text-sm">
        Your organisation is on <span className="rounded-full bg-lavender px-2.5 py-0.5 font-semibold text-navy">{tier === "plus" ? "Plus" : "Free"}</span>.
      </p>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <section aria-labelledby="free-title" className={`${card} ${tier === "free" ? "border-navy" : "border-lavender"}`}>
          <h2 id="free-title" className="text-lg font-semibold text-navy">Free</h2>
          <ul className="list-disc pl-5 text-sm">{BOTH.map((f) => <li key={f}>{f}</li>)}</ul>
        </section>
        <section aria-labelledby="plus-title" className={`${card} ${tier === "plus" ? "border-navy" : "border-lavender"}`}>
          <h2 id="plus-title" className="text-lg font-semibold text-navy">Plus</h2>
          <p className="text-sm text-gray-600">Everything in Free, and:</p>
          <ul className="list-disc pl-5 text-sm">{FEATURES.map((f) => <li key={f}>{FEATURE_LABELS[f]}</li>)}</ul>
        </section>
      </div>
      <PlanSwitch tier={tier} />
      <p className="max-w-3xl text-sm text-gray-600">
        Syn does not take payment for Plus in this project. An admin switches the plan here, and the change is written to the audit trail.
      </p>
    </>
  );
}

export default function PlanPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Plan</h1>
        <p className="mt-1 text-sm text-gray-500">Free or Plus: what your organisation can use.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <PlanContent />
      </Suspense>
    </div>
  );
}
