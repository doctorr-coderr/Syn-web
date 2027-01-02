// A simple limit for the donor API: 60 requests a minute per key. It lives in this server's memory, so it is per server
// instance (Phase 9 hardens it). A fixed one-minute window keeps the code small and easy to test.
export const LIMIT_PER_MINUTE = 60;
const WINDOW_MS = 60_000;

type Window = { start: number; used: number };
const windows = new Map<string, Window>();

export type RateResult = { ok: true } | { ok: false; retryAfterSeconds: number };

export function checkRateLimit(keyId: string, now = Date.now()): RateResult {
  // Forget windows that ended, so the map cannot grow without end.
  if (windows.size > 5000) for (const [k, w] of windows) if (now - w.start >= WINDOW_MS) windows.delete(k);
  let w = windows.get(keyId);
  if (!w || now - w.start >= WINDOW_MS) { w = { start: now, used: 0 }; windows.set(keyId, w); }
  if (w.used >= LIMIT_PER_MINUTE) return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) };
  w.used += 1;
  return { ok: true };
}

/** For tests. */
export function resetRateLimits(): void { windows.clear(); }
