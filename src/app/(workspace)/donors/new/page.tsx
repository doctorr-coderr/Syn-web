import { Suspense } from "react";
import DonorForm from "@/components/donors/DonorForm";
import { requirePageUser } from "@/server/auth/page";

async function NewDonorForm() {
  await requirePageUser("donor.edit");
  return <DonorForm />;
}

export default function NewDonorPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">Add donor</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <NewDonorForm />
      </Suspense>
    </div>
  );
}
