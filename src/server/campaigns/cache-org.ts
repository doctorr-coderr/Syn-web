// After a plan change, the public pages must stop (or start) offering monthly gifts on the next visit, not up to 60 seconds later.
import { and, eq } from "drizzle-orm";
import { campaigns } from "../db/schema";
import { withTenant } from "../db/tenant";
import { refreshPublicPage } from "./cache";

export async function refreshOrgPublicPages(orgId: string): Promise<void> {
  const rows = await withTenant(orgId, (tx) =>
    tx.select({ slug: campaigns.slug }).from(campaigns).where(and(eq(campaigns.organizationId, orgId), eq(campaigns.status, "published"))));
  refreshPublicPage(...rows.map((r) => r.slug));
}
