import Link from "next/link";
import { Suspense } from "react";
import ImportWizard from "@/components/imports/ImportWizard";
import { requirePageUser } from "@/server/auth/page";

async function Guard() {
  await requirePageUser("import.run");
  return <ImportWizard />;
}

export default function NewImportPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/imports" className="text-sm text-brand underline">Back to imports</Link>
        <h1 className="mt-2 text-2xl font-bold">New import</h1>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <Guard />
      </Suspense>
    </div>
  );
}
