// Called right after a change that enqueued a job, so the work starts at once instead of waiting for the
// scheduled run (SDS 10.1). TRACK B replaces this body with a call into the worker. It must never throw
// and never block the caller: if it fails, the scheduled run still picks the job up.
export function triggerJobs(): void {
  // Phase 5, Track B
}
