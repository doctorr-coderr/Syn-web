/** One big number on the dashboard. */
export default function StatTile({ label, value, hint, large = false }: { label: string; value: string; hint?: string; large?: boolean }) {
  return (
    <div className={"flex flex-col gap-1 rounded-lg border border-lavender p-4 " + (large ? "bg-lavender/40" : "")}>
      <span className="text-sm font-medium text-gray-600">{label}</span>
      <span className={"font-bold text-navy " + (large ? "text-3xl" : "text-2xl")}>{value}</span>
      {hint && <span className="text-xs text-gray-500">{hint}</span>}
    </div>
  );
}
