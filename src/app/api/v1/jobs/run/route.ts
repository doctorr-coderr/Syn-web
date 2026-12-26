// POST /api/v1/jobs/run   runs the due background jobs (receipts, retries).
// Protected by the x-jobs-secret header (must equal JOBS_SECRET). A wrong or missing secret is 401 and
// nothing runs. Called every 5 minutes by .github/workflows/jobs.yml, and right after a gift succeeds.
import { UnauthorizedError } from "@/server/http/errors";
import { withErrorHandling } from "@/server/http/handler";
import { jobsSecretMatches } from "@/server/jobs/secret";
import { runDueJobs } from "@/server/jobs/worker";

export const POST = withErrorHandling(async (req) => {
  if (!jobsSecretMatches(req.headers.get("x-jobs-secret"))) throw new UnauthorizedError("Invalid jobs secret");
  return Response.json(await runDueJobs());
});
