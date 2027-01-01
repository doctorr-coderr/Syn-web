// Audit entries must never show secrets (Phase 7). The writers already keep secrets out; this is the second
// lock, applied whenever an entry is shown on screen or written to a CSV file: any value whose name looks like a
// secret is replaced, however deep it sits.
const SECRET_NAME = /pass(word)?|secret|token|hash|api[_-]?key|authorization|whsec|card|cvc/i;
// "key_prefix" is the harmless first characters of an API key, shown on purpose.
const ALLOWED = new Set(["keyPrefix", "key_prefix"]);

export const REDACTED = "[hidden]";

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 8) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_NAME.test(k) && !ALLOWED.has(k) ? REDACTED : redactSecrets(v, depth + 1);
    }
    return out;
  }
  // A string that looks like one of our API keys or a Stripe webhook secret is hidden even under an innocent name.
  if (typeof value === "string" && /(syn_live_[A-Za-z0-9]{8,}|whsec_[A-Za-z0-9]+)/.test(value)) return REDACTED;
  return value;
}
