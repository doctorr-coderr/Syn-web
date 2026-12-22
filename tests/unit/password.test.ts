import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/server/auth/password";
import { InvalidError } from "../../src/server/http/errors";

describe("password hashing", () => {
  it("hashes with Argon2id and verifies the right password", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(hash).not.toContain("correct horse");
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
  });

  it("rejects a wrong password", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse batterY", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
  });

  it("gives a different hash each time for the same password (random salt)", async () => {
    const a = await hashPassword("same-password-123");
    const b = await hashPassword("same-password-123");
    expect(a).not.toBe(b);
    expect(await verifyPassword("same-password-123", a)).toBe(true);
    expect(await verifyPassword("same-password-123", b)).toBe(true);
  });

  it("refuses passwords shorter than 10 characters, with a field message", async () => {
    await expect(hashPassword("short")).rejects.toBeInstanceOf(InvalidError);
    await expect(hashPassword("123456789")).rejects.toMatchObject({
      code: "invalid",
      fields: { password: expect.any(String) },
    });
    await expect(hashPassword("1234567890")).resolves.toEqual(expect.any(String));
  });

  it("refuses absurdly long passwords", async () => {
    await expect(hashPassword("x".repeat(129))).rejects.toBeInstanceOf(InvalidError);
    expect(await verifyPassword("x".repeat(5000), "$argon2id$whatever")).toBe(false);
  });

  it("treats a broken stored hash as 'no match' instead of throwing", async () => {
    expect(await verifyPassword("whatever-password", "not-a-hash")).toBe(false);
    expect(await verifyPassword("whatever-password", "")).toBe(false);
  });
});
