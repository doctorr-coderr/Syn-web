// Job handlers owned by messaging (Phase 8 Track A). The worker spreads this object into its handler table.
import { z } from "zod";
import type { JobHandler } from "../jobs/types";
import { processBatch } from "./send";

const payload = z.object({ batchId: z.uuid() });

/** Job type "send_message_batch": send every pending recipient of one batch. */
const sendMessageBatch: JobHandler = async (job) => {
  if (!job.organizationId) throw new Error("send_message_batch job has no organisation");
  const { batchId } = payload.parse(job.payload);
  const r = await processBatch(job.organizationId, batchId);
  return { note: `sent ${r.sent}, failed ${r.failed}, skipped ${r.skipped}` };
};

export const messagingJobHandlers: Record<string, JobHandler> = { send_message_batch: sendMessageBatch };
