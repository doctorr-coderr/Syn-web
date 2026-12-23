import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { organizations, sessions, users } from "../../src/server/db/schema";
import { signIn, MAX_FAILED_ATTEMPTS } from "../../src/server/auth/sign-in";
import { signUp } from "../../src/server/auth/sign-up";

const email = `lockrace${Date.now()}@example.com`;
let orgId: string | undefined;

afterAll(async () => {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (u) {
    await db.delete(sessions).where(eq(sessions.userId, u.id));
    await db.delete(users).where(eq(users.id, u.id));
  }
  if (orgId) await db.delete(organizations).where(eq(organizations.id, orgId));
  await pool.end();
});

describe("sign-in lockout under parallel attempts", () => {
  it("never checks more than 5 wrong passwords, even when 30 arrive at the same moment", async () => {
    const { organization } = await signUp({ organisationName: "Lock Race", email, password: "correct-horse-battery" });
    orgId = organization.id;

    const results = await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) => signIn({ email, password: `wrong-guess-${i}-xx` })),
    );
    const messages = results.map((r) => (r.status === "rejected" ? (r.reason as Error).message : "SUCCESS"));
    const plainWrong = messages.filter((m) => m === "Wrong email or password").length;
    const locked = messages.filter((m) => m.startsWith("Too many failed attempts")).length;

    expect(messages).not.toContain("SUCCESS");
    expect(plainWrong).toBeLessThan(MAX_FAILED_ATTEMPTS); // the 5th wrong one answers "locked"
    expect(plainWrong + locked).toBe(30);

    // the right password is refused while locked
    await expect(signIn({ email, password: "correct-horse-battery" })).rejects.toThrow(/Too many failed attempts/);
  });
});
