// The secret behind an unsubscribe link. The raw token exists only in the email; the database keeps its SHA-256 hash.
// The two public lookups run through SECURITY DEFINER functions (migration 0017) because nobody is signed in.
import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db/client";

export const hashToken = (raw: string) => createHash("sha256").update(raw).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url"); // 43 characters
const SHAPE = /^[A-Za-z0-9_-]{43}$/;

export const unsubscribeUrl = (raw: string, appUrl = process.env.APP_URL ?? "http://localhost:3000") => `${appUrl}/unsubscribe/${raw}`;

export type UnsubscribeInfo = { organizationName: string; alreadyUnsubscribed: boolean };

/** What the confirm page may show: the organisation's name and whether it is already done. Null for any bad token. */
export async function getUnsubscribeInfo(raw: string): Promise<UnsubscribeInfo | null> {
  if (!SHAPE.test(raw)) return null;
  const r = await db.execute<{ organization_name: string; already_unsubscribed: boolean }>(sql`select * from unsubscribe_lookup(${hashToken(raw)})`);
  const row = r.rows[0];
  return row ? { organizationName: row.organization_name, alreadyUnsubscribed: row.already_unsubscribed } : null;
}

/** Turns email consent off for the donor behind the token. Safe to repeat. Null for any bad token. */
export async function applyUnsubscribe(raw: string): Promise<{ changed: boolean } | null> {
  if (!SHAPE.test(raw)) return null;
  const r = await db.execute<{ changed: boolean }>(sql`select * from unsubscribe_apply(${hashToken(raw)})`);
  const row = r.rows[0];
  return row ? { changed: row.changed } : null;
}
