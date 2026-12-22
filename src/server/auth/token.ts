// Random tokens for sessions (and later password reset links). Only the hash is stored (SDS D-08).
import { createHmac, randomBytes } from "node:crypto";

/** A 256-bit random token, safe to put in a cookie or a link. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Hash a token for storage. HMAC with SESSION_PEPPER, so a leaked database alone
 * is not enough to work out valid tokens. The same token always gives the same hash.
 */
export function hashToken(token: string): string {
  const pepper = process.env.SESSION_PEPPER;
  if (!pepper) throw new Error("SESSION_PEPPER is not set. Add it to .env.local");
  return createHmac("sha256", pepper).update(token).digest("hex");
}
