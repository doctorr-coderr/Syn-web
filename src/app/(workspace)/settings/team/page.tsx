import { Suspense } from "react";
import InviteForm from "@/components/team/InviteForm";
import MemberList from "@/components/team/MemberList";
import PendingInvites from "@/components/team/PendingInvites";
import { requirePageUser } from "@/server/auth/page";
import { listPendingInvitations } from "@/server/team/invitations";
import { listMembers } from "@/server/team/members";

async function TeamContent() {
  const user = await requirePageUser("team.view");
  const [members, invites] = await Promise.all([
    listMembers(user.organizationId),
    listPendingInvitations(user.organizationId),
  ]);

  return (
    <>
      <MemberList members={members} currentUserId={user.id} />
      <PendingInvites invites={invites.map((i) => ({ ...i, expiresAt: i.expiresAt.toISOString() }))} />
      <InviteForm />
    </>
  );
}

export default function TeamSettingsPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <div>
        <h1 className="text-2xl font-bold">Team</h1>
        <p className="mt-1 text-sm text-gray-500">Invite people, choose what each person may do, and deactivate people who leave.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <TeamContent />
      </Suspense>
    </div>
  );
}
