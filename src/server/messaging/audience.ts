// Who a message goes to. The same function is used to show the count, to create the recipient rows, and (for the
// consent part) again at the moment of sending. Consent means: the donor agreed to this channel, and for email
// has an address; for SMS has a number. Nothing here sends anything.
import { and, eq, exists, sql } from "drizzle-orm";
import { z } from "zod";
import { donors, gifts, campaigns } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { InvalidError } from "../http/errors";

export const MAX_RECIPIENTS = 2000;

export const audienceSchema = z.object({
  tag: z.string().trim().toLowerCase().min(1).max(40).optional(),
  campaignId: z.uuid({ error: "Choose a campaign from the list" }).optional(),
  givenInLastDays: z.number({ error: "Days must be a number" }).int().min(1, { error: "Days must be between 1 and 3650" }).max(3650, { error: "Days must be between 1 and 3650" }).optional(),
});
export type Audience = z.infer<typeof audienceSchema>;
export type Channel = "email" | "sms";

export function parseAudience(raw: unknown): Audience {
  const r = audienceSchema.safeParse(raw ?? {});
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const i of r.error.issues) fields[String(i.path[0] ?? "audience")] ??= i.message;
    throw new InvalidError("Check who should get this message", fields);
  }
  return r.data;
}

export type AudienceRecipient = { id: string; name: string; address: string };
export type AudienceResult = {
  /** Would be sent. */
  recipients: AudienceRecipient[];
  /** Matched the filters but will not be sent, and why. */
  skippedNoContact: number;
  skippedNoConsent: number;
};

const donorFilter = (orgId: string, a: Audience) => {
  const conds = [eq(donors.organizationId, orgId)];
  if (a.tag) conds.push(sql`${a.tag} = any(${donors.tags})`);
  if (a.campaignId) {
    conds.push(exists(
      // gifts count only when succeeded, like every total in Syn
      sql`(select 1 from ${gifts} g where g.donor_id = ${donors.id} and g.organization_id = ${orgId} and g.campaign_id = ${a.campaignId} and g.status = 'succeeded')`,
    ));
  }
  if (a.givenInLastDays) {
    conds.push(sql`exists (select 1 from ${gifts} g where g.donor_id = ${donors.id} and g.organization_id = ${orgId} and g.status = 'succeeded'
      and coalesce(g.received_on, (g.paid_at at time zone 'UTC')::date) >= (current_date - ${a.givenInLastDays}::int))`);
  }
  return and(...conds);
};

export async function resolveAudienceTx(tx: Tx, orgId: string, a: Audience, channel: Channel): Promise<AudienceResult> {
  // an unknown campaign id must not silently match nothing: it is a mistake the sender should see
  if (a.campaignId) {
    const [c] = await tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.id, a.campaignId), eq(campaigns.organizationId, orgId))).limit(1);
    if (!c) throw new InvalidError("Check who should get this message", { campaignId: "Campaign not found" });
  }
  const rows = await tx.select({ id: donors.id, name: donors.name, email: donors.email, phone: donors.phone, consentEmail: donors.consentEmail, consentSms: donors.consentSms })
    .from(donors).where(donorFilter(orgId, a)).orderBy(donors.createdAt, donors.id);
  const recipients: AudienceRecipient[] = [];
  let skippedNoContact = 0;
  let skippedNoConsent = 0;
  for (const d of rows) {
    const address = channel === "email" ? d.email?.trim() : d.phone?.trim();
    const consent = channel === "email" ? d.consentEmail : d.consentSms;
    if (!consent) skippedNoConsent++;
    else if (!address) skippedNoContact++;
    else recipients.push({ id: d.id, name: d.name, address });
  }
  return { recipients, skippedNoContact, skippedNoConsent };
}

export async function resolveAudience(orgId: string, a: Audience, channel: Channel = "email"): Promise<AudienceResult> {
  return withTenant(orgId, (tx) => resolveAudienceTx(tx, orgId, a, channel));
}

