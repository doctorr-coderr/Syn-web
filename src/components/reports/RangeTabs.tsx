import Link from "next/link";
import { DASHBOARD_RANGES, type DashboardRange } from "@/server/reports/dates";

export const RANGE_LABELS: Record<DashboardRange, string> = {
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  year: "Last 12 months",
  all: "All time",
};

/** The time range choice. Plain links, so it works without JavaScript and the address can be shared. */
export default function RangeTabs({ active }: { active: DashboardRange }) {
  return (
    <nav aria-label="Time range" className="flex flex-wrap gap-2">
      {DASHBOARD_RANGES.map((r) => (
        <Link
          key={r}
          href={r === "30d" ? "/dashboard" : `/dashboard?range=${r}`}
          aria-current={r === active ? "page" : undefined}
          className={
            "rounded-full border px-4 py-1.5 text-sm font-medium " +
            (r === active ? "border-navy bg-navy text-white" : "border-gray-300 text-navy hover:bg-lavender")
          }
        >
          {RANGE_LABELS[r]}
        </Link>
      ))}
    </nav>
  );
}
