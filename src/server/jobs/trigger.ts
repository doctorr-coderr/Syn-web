// Called right after a change that enqueued a job, so the work starts at once instead of waiting for the
// scheduled run (SDS 10.1). It never throws and never makes the caller wait: if anything goes wrong the
// scheduled run (POST /api/v1/jobs/run) still picks the job up.
import { after } from "next/server";

export function triggerJobs(): void {
  try {
    // Loaded only now, so callers (the webhook) do not pull the PDF library in at start-up.
    const run = () =>
      import("./worker")
        .then((m) => m.runDueJobs())
        .catch(() => undefined);
    try {
      after(run); // inside a request: keeps running after the response is sent
    } catch {
      void run(); // outside a request (a test, a script)
    }
  } catch {
    // never throw
  }
}
