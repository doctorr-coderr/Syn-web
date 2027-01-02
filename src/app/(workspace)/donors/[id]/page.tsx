import { notFound } from "next/navigation";
import { Suspense } from "react";
import RecurringList from "@/components/gifts/RecurringList";
import DonorForm from "@/components/donors/DonorForm";
import { formatCents } from "@/lib/money";
import { requirePageUser } from "@/server/auth/page";
import { getDonor, getDonorHistory } from "@/server/crm/donors";
import { listSubscriptions } from "@/server/subscriptions";
import { NotFoundError } from "@/server/http/errors";
import { parseId } from "@/server/http/ids";
import { can } from "@/server/permissions";

async function DonorDetail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser("donor.view");
  const { id: rawId } = await params;
  let donor;
  try {
    donor = await getDonor(user.organizationId, parseId(rawId, "Donor"));
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }

  const [history, recurring] = await Promise.all([
    getDonorHistory(user.organizationId, donor.id),
    can(user.role, "gift.view") ? listSubscriptions(user.organizationId, { donorId: donor.id }) : Promise.resolve([]),
  ]);

  return (
    <>
      <div>
        <h1 className="text-2xl font-bold">{donor.name}</h1>
        <p className="mt-1 text-sm text-gray-500">Added {donor.createdAt.toLocaleDateString("en-US")}</p>
      </div>
      <DonorForm
        key={donor.updatedAt.toISOString()}
        canEdit={can(user.role, "donor.edit")}
        initial={{
          id: donor.id,
          name: donor.name,
          email: donor.email ?? "",
          phone: donor.phone ?? "",
          tags: donor.tags,
          consentEmail: donor.consentEmail,
          consentSms: donor.consentSms,
        }}
      />
      {recurring.length > 0 && (
        <section className="flex max-w-xl flex-col gap-3">
          <h2 className="text-lg font-semibold">Recurring gifts</h2>
          <RecurringList rows={recurring} canManage={can(user.role, "recurring.manage")} showDonor={false} />
        </section>
      )}
      <section className="flex max-w-xl flex-col gap-3">
        <h2 className="text-lg font-semibold">Giving history</h2>
        {history.gifts.length === 0 ? (
          <p className="text-sm text-gray-500">No gifts yet.</p>
        ) : (
          <>
            <p className="text-sm text-gray-500">
              {formatCents(history.totalCents)} given in {history.giftCount} {history.giftCount === 1 ? "gift" : "gifts"}
            </p>
            <ul className="flex flex-col divide-y divide-lavender rounded-lg border border-lavender">
              {history.gifts.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <div className="flex flex-col">
                    <span className="font-semibold text-navy">{formatCents(g.amountCents)}</span>
                    <span className="text-gray-500">{g.campaignTitle ?? (g.source === "online" ? "Online gift" : "Gift")}</span>
                  </div>
                  <div className="flex items-center gap-3 text-gray-500">
                    {g.status !== "succeeded" && <span className="rounded-full bg-lavender px-2 py-0.5 text-xs text-navy">{g.status}</span>}
                    <span>{g.date.toLocaleDateString("en-US")}</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}

export default function DonorPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex flex-col gap-6">
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <DonorDetail params={params} />
      </Suspense>
    </div>
  );
}
