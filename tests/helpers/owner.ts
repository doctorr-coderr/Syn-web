// Test cleanup with the OWNER role. The app role cannot delete audit entries (by design), so a test that
// creates audit rows must clean up as the owner. Deletes everything an organisation owns, in the order
// the foreign keys need, then the organisation itself.
import { Pool } from "pg";

let ownerPool: Pool | null = null;
const owner = () => (ownerPool ??= new Pool({ connectionString: process.env.DATABASE_OWNER_URL }));

export async function purgeOrganisations(orgIds: string[]): Promise<void> {
  if (orgIds.length === 0) return;
  const p = owner();
  const steps = [
    "delete from audit_log where organization_id = any($1)",
    "delete from message_recipients where organization_id = any($1)",
    "delete from unsubscribe_tokens where organization_id = any($1)",
    "delete from message_batches where organization_id = any($1)",
    "delete from message_templates where organization_id = any($1)",
    "delete from event_registrations where organization_id = any($1)",
    "delete from events where organization_id = any($1)",
    "delete from receipts where organization_id = any($1)",
    "delete from receipt_counters where organization_id = any($1)",
    "delete from jobs where organization_id = any($1)",
    "delete from gifts where organization_id = any($1)",
    "delete from subscriptions where organization_id = any($1)",
    "delete from api_keys where organization_id = any($1)",
    "delete from custom_domains where organization_id = any($1)",
    "delete from campaigns where organization_id = any($1)",
    "delete from donors where organization_id = any($1)",
    "delete from imports where organization_id = any($1)",
    "delete from invitations where organization_id = any($1)",
    "delete from sessions where user_id in (select id from users where organization_id = any($1))",
    "delete from password_reset_tokens where user_id in (select id from users where organization_id = any($1))",
    "delete from users where organization_id = any($1)",
    "delete from organizations where id = any($1)",
  ];
  for (const sql of steps) await p.query(sql, [orgIds]);
}

export async function closeOwnerPool(): Promise<void> {
  await ownerPool?.end();
  ownerPool = null;
}
