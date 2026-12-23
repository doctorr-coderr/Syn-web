import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import AcceptInviteForm from "@/components/forms/AcceptInviteForm";
import { NotFoundError } from "@/server/http/errors";
import { previewInvitation } from "@/server/team/invitations";

type Props = { params: Promise<{ token: string }> };

async function findInvite(token: string) {
  try {
    return await previewInvitation(token);
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
}

async function InviteContent({ params }: Props) {
  await connection(); // per request: the check reads the clock and the database
  const { token } = await params;
  const invite = await findInvite(token);

  if (!invite) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-bold">This invitation cannot be used</h1>
        <p className="text-sm">The link is not valid, has already been used, or has expired. Ask your administrator to send a new one.</p>
        <Link href="/sign-in" className="text-sm text-brand underline">
          Go to sign in
        </Link>
      </div>
    );
  }
  return <AcceptInviteForm token={token} organizationName={invite.organizationName} email={invite.email} role={invite.role} />;
}

export default function InvitePage({ params }: Props) {
  return (
    <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
      <InviteContent params={params} />
    </Suspense>
  );
}
