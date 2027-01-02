// The background worker (SDS 10.1). runDueJobs() claims up to 20 due jobs, runs them one by one, and
// records the result. A failed job is tried again later (after 1, 5, 15 and 60 minutes) until it has used
// max_attempts, then it is marked failed.
//
// Two workers at the same moment never take the same job: the claim is ONE statement that selects due rows
// FOR UPDATE SKIP LOCKED and marks them running. A job left "running" by a crashed worker is taken again
// after 10 minutes. Delivery is "at least once": a crash right after an email was sent could send it twice.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client";
import { getReceiptPanelData, issueReceipt } from "../receipts/receipts";
import { sendReceiptEmail } from "../receipts/send";
import { eventJobHandlers } from "../events/jobs";
import { messagingJobHandlers } from "../messaging/jobs";
import type { ClaimedJob, Outcome } from "./types";

const BATCH_SIZE = 20;
const RETRY_DELAYS_MINUTES = [1, 5, 15, 60];
const STUCK_AFTER_MINUTES = 10;


const issueReceiptPayload = z.object({ giftId: z.uuid() });

/** Job type "issue_receipt" (the contract with the webhook): issue the receipt, render it, email it. */
async function handleIssueReceipt(job: ClaimedJob): Promise<Outcome> {
  if (!job.organizationId) throw new Error("issue_receipt job has no organisation");
  const { giftId } = issueReceiptPayload.parse(job.payload);
  const orgId = job.organizationId;

  const state = await getReceiptPanelData(orgId, giftId);
  if (!state) throw new Error("Gift not found");
  // A gift that was refunded or voided since the job was queued needs no receipt: finish quietly.
  if (!state.receiptable) return { note: "skipped: the gift is not receiptable" };

  const { receipt } = await issueReceipt(orgId, giftId, null); // returns the existing one on a repeat
  if (receipt.emailStatus === "pending" || receipt.emailStatus === "failed") {
    await sendReceiptEmail(orgId, giftId, receipt.version);
  }
  return {};
}

// Phase 8: each track registers its own job types in its own file (messaging/jobs.ts, events/jobs.ts),
// so neither has to edit this one.
const HANDLERS: Record<string, (job: ClaimedJob) => Promise<Outcome>> = {
  issue_receipt: handleIssueReceipt,
  ...messagingJobHandlers,
  ...eventJobHandlers,
};

async function claimDueJobs(onlyOrganizations: string[] | null): Promise<ClaimedJob[]> {
  const organizationFilter =
    onlyOrganizations === null
      ? sql`true`
      : onlyOrganizations.length === 0
        ? sql`false`
        : sql`organization_id in (${sql.join(onlyOrganizations.map((id) => sql`${id}::uuid`), sql`, `)})`;
  const result = await db.execute<ClaimedJob>(sql`
    update jobs set status = 'running', attempts = attempts + 1, updated_at = now()
    where id in (
      select id from jobs
      where ((status = 'pending' and run_at <= now())
         or (status = 'running' and updated_at < now() - ${STUCK_AFTER_MINUTES} * interval '1 minute'))
        and ${organizationFilter}
      order by run_at
      limit ${BATCH_SIZE}
      for update skip locked
    )
    returning id, type, organization_id as "organizationId", payload, attempts, max_attempts as "maxAttempts"`);
  return result.rows;
}

const shortMessage = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 500);

export type RunSummary = { claimed: number; done: number; retried: number; failed: number };

/**
 * @param options.onlyOrganizations run only these organisations' jobs (used by tests, so parallel test files
 *        never pick up each other's jobs). Leave it out in production: every due job runs.
 */
export async function runDueJobs(options: { onlyOrganizations?: string[] } = {}): Promise<RunSummary> {
  const claimed = await claimDueJobs(options.onlyOrganizations ?? null);
  const summary: RunSummary = { claimed: claimed.length, done: 0, retried: 0, failed: 0 };

  for (const job of claimed) {
    try {
      const handler = HANDLERS[job.type];
      if (!handler) throw new Error(`Unknown job type: ${job.type}`);
      const outcome = await handler(job);
      await db.execute(sql`update jobs set status = 'done', last_error = ${outcome.note ?? null}, updated_at = now() where id = ${job.id}`);
      summary.done++;
    } catch (e) {
      const message = shortMessage(e);
      if (job.attempts >= job.maxAttempts) {
        await db.execute(sql`update jobs set status = 'failed', last_error = ${message}, updated_at = now() where id = ${job.id}`);
        summary.failed++;
      } else {
        const minutes = RETRY_DELAYS_MINUTES[Math.min(job.attempts, RETRY_DELAYS_MINUTES.length) - 1];
        await db.execute(sql`
          update jobs set status = 'pending', last_error = ${message}, updated_at = now(),
                 run_at = now() + ${minutes} * interval '1 minute'
          where id = ${job.id}`);
        summary.retried++;
      }
    }
  }
  return summary;
}
