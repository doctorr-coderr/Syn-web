import { afterEach, describe, expect, it, vi } from "vitest";
import { generateToken, hashToken } from "../../src/server/auth/token";

afterEach(() => vi.unstubAllEnvs());

describe("tokens", () => {
  it("generates long, unique, URL-safe tokens", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes -> 43 characters
  });

  it("hashes the same token to the same value, and never returns the token", () => {
    vi.stubEnv("SESSION_PEPPER", "pepper-one");
    const token = generateToken();
    const h = hashToken(token);
    expect(h).toBe(hashToken(token));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(token);
  });

  it("gives a different hash when the pepper changes", () => {
    vi.stubEnv("SESSION_PEPPER", "pepper-one");
    const one = hashToken("same-token");
    vi.stubEnv("SESSION_PEPPER", "pepper-two");
    expect(hashToken("same-token")).not.toBe(one);
  });

  it("refuses to hash when SESSION_PEPPER is missing", () => {
    vi.stubEnv("SESSION_PEPPER", "");
    expect(() => hashToken("x")).toThrow(/SESSION_PEPPER/);
  });
});
