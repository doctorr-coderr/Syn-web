import { notFound } from "next/navigation";
import { Suspense } from "react";
import DonorForm from "@/components/donors/DonorForm";
import { requirePageUser } from "@/server/auth/page";
import { getDonor } from "@/server/crm/donors";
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
      <section className="max-w-xl">
        <h2 className="text-lg font-semibold">Giving history</h2>
        <p className="mt-1 text-sm text-gray-500">Gifts will appear here once donations are switched on.</p>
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
