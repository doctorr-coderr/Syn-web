import Link from "next/link";
import { Suspense } from "react";
import RecurringList from "@/components/gifts/RecurringList";
import { requirePageUser } from "@/server/auth/page";
import { can } from "@/server/permissions";
import { listSubscriptions } from "@/server/subscriptions";

async function Recurring() {
  const user = await requirePageUser("gift.view");
  const rows = await listSubscriptions(user.organizationId);
  return <RecurringList rows={rows} canManage={can(user.role, "recurring.manage")} showDonor />;
}

export default function RecurringPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Recurring gifts</h1>
        <Link href="/gifts" className="text-sm text-brand underline">All gifts</Link>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <Recurring />
      </Suspense>
    </div>
  );
}
