// Receipt numbers (SDS 6.6): sequential per organisation, never reused, even when two receipts are issued
// at the same moment. One atomic statement does it: the first call creates the counter at 1, every later
// call adds 1, and Postgres makes concurrent callers wait their turn on the row.
import { sql } from "drizzle-orm";
import type { Tx } from "../db/tenant";

export async function nextReceiptNumber(tx: Tx, organizationId: string): Promise<number> {
  const result = await tx.execute<{ last_number: number }>(sql`
    insert into receipt_counters (organization_id, last_number) values (${organizationId}, 1)
    on conflict (organization_id) do update set last_number = receipt_counters.last_number + 1
    returning last_number`);
  return result.rows[0].last_number;
}

/** How a number is shown to people: R-000123. */
export const formatReceiptNumber = (n: number) => `R-${String(n).padStart(6, "0")}`;
