"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import SignOutButton from "./SignOutButton";

type NavItem = { href: string; label: string; plus?: boolean };

// Workspace areas from SDS 9.2. Plus areas stay visible with a small note on Free
// organisations instead of disappearing; opening one shows an upgrade card (Phase 7).
const NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/donors", label: "Donors" },
  { href: "/campaigns", label: "Campaigns" },
  { href: "/gifts", label: "Gifts" },
  { href: "/imports", label: "Import" },
  { href: "/reports", label: "Reports" },
  { href: "/events", label: "Events", plus: true },
  { href: "/messages", label: "Messages", plus: true },
  { href: "/settings", label: "Settings" },
  { href: "/settings/team", label: "Team" },
  { href: "/settings/audit", label: "Audit trail" },
  { href: "/settings/plan", label: "Plan" },
  { href: "/settings/api", label: "API keys", plus: true },
];

export default function Sidebar({ email }: { email?: string }) {
  const pathname = usePathname();

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-lavender bg-white">
      <div className="px-5 py-5 text-2xl font-bold tracking-tight text-navy">Syn</div>
      <nav aria-label="Workspace" className="flex flex-1 flex-col gap-1 px-3 pb-4">
        {NAV.map((item) => {
          // /settings is its own page; /settings/team has its own entry, so Settings must not also light up there.
          const active = pathname === item.href || (item.href !== "/settings" && pathname.startsWith(`${item.href}/`));
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={
                "flex items-center justify-between rounded-md px-3 py-2 text-sm font-medium " +
                (active ? "bg-lavender text-navy" : "text-foreground hover:bg-lavender/60")
              }
            >
              <span>{item.label}</span>
              {item.plus && (
                <span className="rounded-full bg-lavender px-2 py-0.5 text-xs font-semibold text-brand">
                  Plus
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="flex flex-col gap-1 border-t border-lavender px-3 py-4">
        {email && (
          <p className="truncate px-3 text-xs text-gray-500" title={email}>
            {email}
          </p>
        )}
        <SignOutButton />
      </div>
    </aside>
  );
}
