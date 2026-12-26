const STYLES: Record<string, string> = {
  offline: "bg-lavender text-navy",
  online: "bg-white text-brand border border-brand",
  imported: "bg-lavender text-gray-600",
};

/** "Offline" or "Online" next to a gift (FR-070: offline gifts are clearly marked). */
export default function SourceBadge({ source }: { source: string }) {
  return <span className={"rounded-full px-2 py-0.5 text-xs font-medium capitalize " + (STYLES[source] ?? STYLES.imported)}>{source}</span>;
}
