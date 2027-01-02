import type { ReactNode } from "react";
import UpgradeCard from "@/components/settings/UpgradeCard";
import { requirePageUser } from "@/server/auth/page";
import { can } from "@/server/permissions";
import { getTier, hasFeature } from "@/server/tiers/features";

/** Every messages screen: only people who may send see it; a Free organisation sees the upgrade card instead. */
export default async function MessagingGate({ children, needsPlus = true }: { children: (user: Awaited<ReturnType<typeof requirePageUser>>) => ReactNode; needsPlus?: boolean }) {
  const user = await requirePageUser("message.send");
  if (needsPlus && !hasFeature(await getTier(user.organizationId), "messaging")) {
    return <UpgradeCard feature="messaging" canManagePlan={can(user.role, "billing.manage")} />;
  }
  return <>{children(user)}</>;
}
