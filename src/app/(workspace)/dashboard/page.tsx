import { Suspense } from "react";
import { requirePageUser } from "@/server/auth/page";

async function DashboardContent() {
  await requirePageUser();
  return <p className="mt-2">Totals and reports will appear here once gifts exist.</p>;
}

export default function DashboardPage() {
  return (
    <div>
      <h1 className="text-2xl font-bold">Dashboard</h1>
      <Suspense fallback={<p className="mt-2 text-gray-500">Loading...</p>}>
        <DashboardContent />
      </Suspense>
    </div>
  );
}
