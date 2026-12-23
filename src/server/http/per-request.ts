import { connection } from "next/server";

/**
 * Mark a GET route handler as "answer per request, never at build time".
 * With Cache Components, a GET handler that reads no request data could be prerendered. Waiting
 * for connection() outside withErrorHandling lets Next.js stop the prerender cleanly, instead of
 * the error wrapper catching its signal.
 *
 *   export const GET = perRequest(withErrorHandling(async () => { ... }));
 */
export function perRequest<C>(handler: (req: Request, ctx: C) => Promise<Response> | Response) {
  return async (req: Request, ctx: C): Promise<Response> => {
    await connection();
    return handler(req, ctx);
  };
}
