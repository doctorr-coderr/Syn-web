import { AppError, InvalidError, type FieldErrors } from "./errors";

export type ErrorBody = {
  error: { code: string; message: string; fields: FieldErrors };
};

function errorResponse(status: number, code: string, message: string, fields: FieldErrors = {}) {
  const body: ErrorBody = { error: { code, message, fields } };
  return Response.json(body, { status });
}

// Zod errors are recognised by shape so this file does not depend on the zod package.
type ZodLikeIssue = { path: (string | number)[]; message: string };
function isZodError(e: unknown): e is { issues: ZodLikeIssue[] } {
  return (
    typeof e === "object" &&
    e !== null &&
    (e as { name?: unknown }).name === "ZodError" &&
    Array.isArray((e as { issues?: unknown }).issues)
  );
}

/**
 * Wrap a route handler so thrown errors become the standard error response.
 *
 *   export const POST = withErrorHandling(async (req) => { ... return Response.json(...) });
 *
 * Works for dynamic routes too: the second argument (Next's context with params) is passed through.
 */
export function withErrorHandling<C = unknown>(
  handler: (req: Request, ctx: C) => Promise<Response> | Response,
) {
  return async (req: Request, ctx: C): Promise<Response> => {
    try {
      return await handler(req, ctx);
    } catch (e) {
      if (e instanceof AppError) {
        return errorResponse(e.status, e.code, e.message, e.fields);
      }
      if (isZodError(e)) {
        const fields: FieldErrors = {};
        for (const issue of e.issues) {
          const key = issue.path.join(".") || "_";
          if (!(key in fields)) fields[key] = issue.message;
        }
        const invalid = new InvalidError("Some fields are not valid", fields);
        return errorResponse(invalid.status, invalid.code, invalid.message, invalid.fields);
      }
      // Unknown failure: log the error type only (never request bodies, emails or tokens).
      // Stripe's own error text (for example "Connect is not enabled") is safe to log: it holds a request id
      // and a reason, never card data or our request body. Everything else logs the type only.
      const stripeType = typeof e === "object" && e !== null ? (e as { type?: unknown }).type : undefined;
      if (typeof stripeType === "string" && stripeType.startsWith("Stripe") && e instanceof Error) {
        console.error("Unhandled Stripe error in route handler:", stripeType, "|", e.message);
      } else {
        console.error("Unhandled error in route handler:", e instanceof Error ? e.name : typeof e);
      }
      return errorResponse(500, "internal", "Something went wrong");
    }
  };
}
