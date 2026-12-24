const STYLES = {
  draft: "bg-gray-100 text-gray-700",
  published: "bg-lavender text-navy",
  archived: "bg-gray-200 text-gray-600",
} as const;
const LABELS = { draft: "Draft", published: "Published", archived: "Archived" } as const;

export default function StatusBadge({ status }: { status: keyof typeof STYLES }) {
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STYLES[status]}`}>{LABELS[status]}</span>;
}
