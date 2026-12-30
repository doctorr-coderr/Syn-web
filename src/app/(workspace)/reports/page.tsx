import Link from "next/link";
import { Suspense } from "react";
import { requirePageUser } from "@/server/auth/page";
import { can } from "@/server/permissions";

const REPORTS = [
  { href: "/reports/gifts", title: "Gifts", text: "Every gift between two dates, with the donor, campaign, fees and what you kept." },
  { href: "/reports/donors", title: "Donors", text: "Each donor's total, number of gifts, first and last gift, and who has not given in the last 12 months." },
  { href: "/reports/campaigns", title: "Campaigns", text: "Goal, amount raised, percent of goal and number of gifts for every campaign." },
];

async function ReportList() {
  const user = await requirePageUser("report.view");
  return (
    <>
      <ul className="grid gap-4 md:grid-cols-3">
        {REPORTS.map((r) => (
          <li key={r.href} className="flex flex-col gap-2 rounded-lg border border-lavender p-4">
            <Link href={r.href} className="text-lg font-semibold text-navy underline-offset-2 hover:underline">{r.title}</Link>
            <p className="text-sm text-gray-600">{r.text}</p>
          </li>
        ))}
      </ul>
      <p className="max-w-2xl text-sm text-gray-600">
        Reports count gifts that succeeded: online, offline and imported. Voided, refunded and unfinished gifts are left out, so these numbers
        always match the dashboard and each campaign page.
        {!can(user.role, "donor.export") && " Downloading the donor list needs the finance or admin role, because it contains emails and phone numbers."}
      </p>
    </>
  );
}

export default function ReportsPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">Reports</h1>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <ReportList />
      </Suspense>
    </div>
  );
}
