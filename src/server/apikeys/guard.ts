// The door of the donor API (/api/v1/open/...). A request arrives with a Bearer key and no organisation, so the key
// is looked up by its hash through the narrow api_key_lookup function, which returns only what this needs.
//
// The order matters:
//   1. the key (401, one message for a missing, malformed, unknown or revoked key: nothing tells them apart)
//   2. the organisation's plan (403 "This is a Plus feature")
//   3. the rate limit (429 with Retry-After)
//   4. the scope (403)
// so a bad key learns nothing about plans, and a key cannot probe scopes faster than the limit allows.
import { sql } from "drizzle-orm";
import { db } from "../db/client";
import { ForbiddenError, UnauthorizedError } from "../http/errors";
import { withErrorHandling } from "../http/handler";
import { getTier, hasFeature, PlanRequiredError } from "../tiers/features";
import type { apiKeyScopes } from "../db/schema";
import { hashKey, KEY_SHAPE } from "./keys";
import { checkRateLimit } from "./rate-limit";

export type Scope = (typeof apiKeyScopes)[number];
export type KeyAuth = { keyId: string; orgId: string; scopes: string[] };

/** The same text for every bad-key case, so the answer never says which case it was. */
export const BAD_KEY_MESSAGE = "Invalid or missing API key";

type Found = { id: string; organization_id: string; scopes: string[]; revoked_at: Date | null };

export async function authenticateKey(req: Request): Promise<KeyAuth> {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer +(\S+)$/i.exec(header.trim());
  const key = match?.[1];
  if (!key || !KEY_SHAPE.test(key)) throw new UnauthorizedError(BAD_KEY_MESSAGE);
  const found = (await db.execute(sql`select * from api_key_lookup(${hashKey(key)})`)).rows as Found[];
  const row = found[0];
  if (!row || row.revoked_at) throw new UnauthorizedError(BAD_KEY_MESSAGE);
  return { keyId: row.id, orgId: row.organization_id, scopes: row.scopes };
}

function tooMany(retryAfterSeconds: number): Response {
  return Response.json(
    { error: { code: "rate_limited", message: "Too many requests. Try again shortly.", fields: {} } },
    { status: 429, headers: { "retry-after": String(retryAfterSeconds) } },
  );
}

/** Runs `handler` for a request that passed the door. Exported so tests can run it without the route files. */
export async function runOpenRequest(
  req: Request, scope: Scope, handler: (req: Request, auth: KeyAuth) => Promise<Response> | Response, now = Date.now(),
): Promise<Response> {
  const auth = await authenticateKey(req);
  // A key made while the organisation was on Plus stops working when it goes back to Free.
  if (!hasFeature(await getTier(auth.orgId), "api")) throw new PlanRequiredError("api");
  const rate = checkRateLimit(auth.keyId, now);
  if (!rate.ok) return tooMany(rate.retryAfterSeconds);
  if (!auth.scopes.includes(scope)) throw new ForbiddenError("This key does not have permission to do that");
  // Remember the use, at most once a minute (the function enforces that). A failure here must not fail the request.
  try { await db.execute(sql`select api_key_touch(${auth.keyId}::uuid)`); } catch { /* best effort */ }
  const res = await handler(req, auth);
  res.headers.set("cache-control", "private, no-store");
  return res;
}

/** A route handler for the donor API: `export const GET = openRoute("donors:read", async (req, auth) => ...)`. */
export function openRoute<C = unknown>(scope: Scope, handler: (req: Request, auth: KeyAuth, ctx: C) => Promise<Response> | Response) {
  return withErrorHandling<C>((req, ctx) => runOpenRequest(req, scope, (r, auth) => handler(r, auth, ctx)));
}
