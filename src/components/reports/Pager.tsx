import Link from "next/link";

/** Previous / next links for a paged table. `hrefFor(page)` builds the address, keeping the filters. */
export default function Pager({ page, pages, hrefFor }: { page: number; pages: number; hrefFor: (page: number) => string }) {
  if (pages <= 1) return null;
  const link = "rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-navy hover:bg-lavender";
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3">
      {page > 1 ? <Link href={hrefFor(page - 1)} className={link}>Previous</Link> : <span />}
      <span className="text-sm text-gray-600">Page {page} of {pages.toLocaleString("en-US")}</span>
      {page < pages ? <Link href={hrefFor(page + 1)} className={link}>Next</Link> : <span />}
    </nav>
  );
}
