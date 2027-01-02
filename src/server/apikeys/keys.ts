// API keys (Phase 7, FR "connect other tools"). A key is shown ONCE, when it is created. Only its SHA-256 hash and
// its first characters (so a person can tell keys apart) are stored. A key never goes into a log, an audit entry,
// an error message or a list.
import { createHash, randomInt } from "node:crypto";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "../audit";
import { apiKeyScopes, apiKeys } from "../db/schema";
import { withTenant } from "../db/tenant";
import { ConflictError, NotFoundError } from "../http/errors";
import { requireFeature } from "../tiers/features";

export const KEY_PREFIX = "syn_live_";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const RANDOM_LENGTH = 32;
/** "syn_live_" plus 4 random characters: enough to tell keys apart, far too little to guess one. */
const SHOWN_PREFIX_LENGTH = KEY_PREFIX.length + 4;
export const MAX_ACTIVE_KEYS = 25;
/** The exact shape of a key. Anything else is refused before the database is asked. */
export const KEY_SHAPE = /^syn_live_[A-Za-z0-9]{32}$/;

export const SCOPE_LABELS: Record<(typeof apiKeyScopes)[number], string> = {
  "donors:read": "Read donors",
  "donors:write": "Create and update donors",
  "gifts:read": "Read gifts",
};

export const createKeySchema = z.object({
  name: z.string({ error: "Enter a name" }).trim().min(1, "Enter a name").max(60, "Use at most 60 characters"),
  scopes: z
    .array(z.enum(apiKeyScopes, { error: "Choose from the listed permissions" }), { error: "Choose at least one permission" })
    .min(1, "Choose at least one permission")
    .transform((list) => [...new Set(list)]),
});

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** 32 characters from a secure random source (no modulo bias: randomInt picks uniformly). */
export function generateKey(): string {
  let out = "";
  for (let i = 0; i < RANDOM_LENGTH; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return KEY_PREFIX + out;
}

export type ApiKeyRow = {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

const listing = {
  id: apiKeys.id, name: apiKeys.name, keyPrefix: apiKeys.keyPrefix, scopes: apiKeys.scopes,
  lastUsedAt: apiKeys.lastUsedAt, revokedAt: apiKeys.revokedAt, createdAt: apiKeys.createdAt,
};

/** Creates a key. The full key is in the result once and nowhere else. Plus only. */
export async function createApiKey(orgId: string, actorId: string, rawInput: unknown): Promise<{ key: string; apiKey: ApiKeyRow }> {
  const input = createKeySchema.parse(rawInput);
  await requireFeature(orgId, "api");
  const key = generateKey();
  const apiKey = await withTenant(orgId, async (tx) => {
    const [{ active }] = await tx.select({ active: count() }).from(apiKeys).where(and(eq(apiKeys.organizationId, orgId), isNull(apiKeys.revokedAt)));
    if (active >= MAX_ACTIVE_KEYS) throw new ConflictError(`You can have at most ${MAX_ACTIVE_KEYS} active keys. Revoke one you no longer use.`);
    const [row] = await tx.insert(apiKeys).values({
      organizationId: orgId, createdBy: actorId, name: input.name, keyPrefix: key.slice(0, SHOWN_PREFIX_LENGTH),
      keyHash: hashKey(key), scopes: input.scopes,
    }).returning(listing);
    // Name, prefix and scopes only: never the key and never the hash.
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actorId, action: "api_key.created", entityType: "api_key", entityId: row.id,
      after: { name: row.name, keyPrefix: row.keyPrefix, scopes: row.scopes },
    });
    return row;
  });
  return { key, apiKey };
}

/** The organisation's keys, newest first. Never includes the key or its hash. Plus only. */
export async function listApiKeys(orgId: string): Promise<ApiKeyRow[]> {
  await requireFeature(orgId, "api");
  return withTenant(orgId, (tx) =>
    tx.select(listing).from(apiKeys).where(eq(apiKeys.organizationId, orgId)).orderBy(desc(apiKeys.createdAt), desc(apiKeys.id)));
}

/**
 * Stops a key at once. Allowed on any plan: an organisation that went back to Free must still be able to switch
 * off a key it made while on Plus.
 */
export async function revokeApiKey(orgId: string, actorId: string, keyId: string): Promise<ApiKeyRow> {
  return withTenant(orgId, async (tx) => {
    const [row] = await tx.select(listing).from(apiKeys)
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.organizationId, orgId))).for("update").limit(1);
    if (!row) throw new NotFoundError("API key not found"); // 404, never 403
    if (row.revokedAt) throw new ConflictError("This key is already revoked");
    const [revoked] = await tx.update(apiKeys).set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.organizationId, orgId))).returning(listing);
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actorId, action: "api_key.revoked", entityType: "api_key", entityId: keyId,
      before: { name: row.name, keyPrefix: row.keyPrefix }, after: { revoked: true },
    });
    return revoked;
  });
}
