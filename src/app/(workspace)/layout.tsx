import { Suspense } from "react";
import Sidebar from "@/components/layout/Sidebar";
import { requirePageUser } from "@/server/auth/page";

// Everything in the workspace needs a signed-in user. Pages check again for themselves,
// because a layout is not run again when the user moves between its pages.
//
// This project uses Cache Components, so anything that reads the request (cookies, params) or
// the database must sit inside <Suspense>. The sidebar waits for the user inside its own
// boundary, and each page wraps its own data the same way.
async function UserSidebar() {
  const user = await requirePageUser();
  return <Sidebar email={user.email} />;
}

export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <Suspense fallback={<aside className="w-60 shrink-0 border-r border-lavender bg-white" />}>
        <UserSidebar />
      </Suspense>
      <main className="flex-1 p-8">{children}</main>
    </div>
  );
}
