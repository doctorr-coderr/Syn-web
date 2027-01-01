// POST /api/v1/org/stripe/connect-link (settings.edit)  ->  { url }
// Creates the organisation's Stripe account if needed and returns Stripe's onboarding link.
import { requirePermission } from "@/server/auth/require";
import { withErrorHandling } from "@/server/http/handler";
import { createConnectLink } from "@/server/org/stripe-connect";

export const POST = withErrorHandling(async () => {
  const user = await requirePermission("settings.edit");
  return Response.json({ url: await createConnectLink(user.organizationId, undefined, user.id) });
});
