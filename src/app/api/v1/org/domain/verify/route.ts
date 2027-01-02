// POST /api/v1/org/domain/verify   look for the TXT record and mark the domain verified (domain.manage, Plus)
import { requirePermission } from "@/server/auth/require";
import { verifyDomain } from "@/server/domains";
import { withErrorHandling } from "@/server/http/handler";

export const POST = withErrorHandling(async () => {
  const user = await requirePermission("domain.manage");
  return Response.json({ domain: await verifyDomain(user.organizationId, { userId: user.id }) });
});
