// Background work (SDS 10.1). enqueueJob only WRITES a row. A worker (Phase 5, Track B) runs due jobs.
// Call it inside the transaction of the change that causes the work, so the job exists exactly when the change does.
import { jobs } from "../db/schema";
import type { Tx } from "../db/tenant";

export type JobType = "issue_receipt" | "send_message_batch" | "send_event_confirmation";

/**
 * @param dedupeKey makes the call safe to repeat: a second job with the same key is ignored.
 *                  Use something that names the thing, like `issue_receipt:<giftId>`.
 * @returns true if a job was added, false if one with this key already existed.
 */
export async function enqueueJob(
  tx: Tx,
  job: { type: JobType; organizationId: string; payload: Record<string, unknown>; dedupeKey: string; runAt?: Date },
): Promise<boolean> {
  const rows = await tx
    .insert(jobs)
    .values({ type: job.type, organizationId: job.organizationId, payload: job.payload, dedupeKey: job.dedupeKey, runAt: job.runAt ?? new Date() })
    .onConflictDoNothing({ target: jobs.dedupeKey })
    .returning({ id: jobs.id });
  return rows.length === 1;
}
