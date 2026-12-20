import { sql } from "drizzle-orm";
import { db } from "./client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Runs fn inside a transaction where app.org_id is set to orgId.
 * The setting lasts only for this transaction (third argument true),
 * so a pooled connection never leaks one organisation into the next request.
 */
export async function withTenant<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID.test(orgId)) throw new Error("withTenant: orgId must be a UUID");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
