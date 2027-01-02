// The shapes shared by the worker and every job handler.
export type ClaimedJob = { id: string; type: string; organizationId: string | null; payload: unknown; attempts: number; maxAttempts: number };
export type Outcome = { note?: string };
export type JobHandler = (job: ClaimedJob) => Promise<Outcome>;
