import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray, like } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { donors, organizations, passwordResetTokens, sessions, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { setEmailSender, type EmailMessage } from "../../src/server/adapters/email";
import { verifyPassword } from "../../src/server/auth/password";
import { requestPasswordReset, resetPassword } from "../../src/server/auth/password-reset";
import { getUserForToken } from "../../src/server/auth/session";
import { LOCK_MINUTES, MAX_FAILED_ATTEMPTS, signIn } from "../../src/server/auth/sign-in";
import { signUp, slugify } from "../../src/server/auth/sign-up";

const tag = `flow${Date.now()}`;
const PASSWORD = "a-long-test-password";
const mail = (name: string) => `${tag}-${name}@Example.com`; // mixed case on purpose
const lower = (s: string) => s.toLowerCase();

const orgIds: string[] = [];
const sent: EmailMessage[] = [];

async function newAccount(name: string, orgName = `Org ${tag} ${name}`) {
  const r = await signUp({ organisationName: orgName, email: mail(name), password: PASSWORD });
  orgIds.push(r.organization.id);
  return r;
}

beforeAll(() => {
  setEmailSender({ send: async (m) => void sent.push(m) });
});
beforeEach(() => {
  sent.length = 0;
});

afterAll(async () => {
  const rows = await db.select({ id: users.id }).from(users).where(like(users.email, `${tag}-%`));
  const userIds = rows.map((r) => r.id);
  if (userIds.length) {
    await db.delete(sessions).where(inArray(sessions.userId, userIds));
    await db.delete(passwordResetTokens).where(inArray(passwordResetTokens.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  }
  for (const id of orgIds) {
    await withTenant(id, (tx) => tx.delete(donors));
    await db.delete(organizations).where(eq(organizations.id, id));
  }
  await pool.end();
});

describe("sign-up", () => {
  it("creates the organisation and its first admin, with a hashed password and lower-case email", async () => {
    const r = await newAccount("a");
    expect(r.user).toMatchObject({ email: lower(mail("a")), role: "admin", status: "active" });
    expect(r.user.organizationId).toBe(r.organization.id);
    const [row] = await db.select().from(users).where(eq(users.id, r.user.id));
    expect(row.passwordHash.startsWith("$argon2id$")).toBe(true);
    expect(row.passwordHash).not.toContain(PASSWORD);
  });

  it("refuses a second account with the same email, in any letter case, and leaves no half-made organisation", async () => {
    await newAccount("dup");
    const before = await db.select({ id: organizations.id }).from(organizations);
    await expect(
      signUp({ organisationName: `Other org ${tag}`, email: lower(mail("dup")).toUpperCase().replace("EXAMPLE.COM", "example.com"), password: PASSWORD }),
    ).rejects.toMatchObject({ code: "conflict", status: 409, fields: { email: expect.any(String) } });
    const after = await db.select({ id: organizations.id }).from(organizations);
    expect(after.length).toBe(before.length);
  });

  it("gives two organisations with the same name different addresses", async () => {
    const a = await signUp({ organisationName: `Same Name ${tag}`, email: mail("s1"), password: PASSWORD });
    const b = await signUp({ organisationName: `Same Name ${tag}`, email: mail("s2"), password: PASSWORD });
    orgIds.push(a.organization.id, b.organization.id);
    expect(a.organization.slug).not.toBe(b.organization.slug);
  });

  it("rejects bad input with field messages", async () => {
    await expect(signUp({ organisationName: "X", email: "nope", password: "short" })).rejects.toMatchObject({
      name: "ZodError",
    });
  });

  it("slugify always returns something usable", () => {
    expect(slugify("Hope Water Initiative")).toBe("hope-water-initiative");
    expect(slugify("  !!!  ")).toBe("organisation");
    expect(slugify("Café & Co.")).toBe("cafe-co");
  });
});

describe("sign-in", () => {
  it("signs in with the right password (email in any case) and the session finds the user", async () => {
    const acc = await newAccount("in1");
    const r = await signIn({ email: mail("in1").toUpperCase(), password: PASSWORD });
    expect(r.user.id).toBe(acc.user.id);
    expect((await getUserForToken(r.token))?.id).toBe(acc.user.id);
  });

  it("gives the same error for a wrong password and an unknown email", async () => {
    await newAccount("in2");
    const wrong = await signIn({ email: mail("in2"), password: "wrong-password-1" }).catch((e) => e);
    const unknown = await signIn({ email: mail("nobody"), password: "wrong-password-1" }).catch((e) => e);
    expect(wrong).toMatchObject({ code: "unauthorized", status: 401 });
    expect(unknown.message).toBe(wrong.message);
  });

  it(`locks the account for ${LOCK_MINUTES} minutes after ${MAX_FAILED_ATTEMPTS} wrong passwords, then lets the right one in`, async () => {
    await newAccount("lock");
    const t0 = new Date();
    for (let i = 1; i < MAX_FAILED_ATTEMPTS; i++) {
      await expect(signIn({ email: mail("lock"), password: "wrong-password-1" }, t0)).rejects.toThrow("Wrong email or password");
    }
    // the 5th wrong attempt tells the user about the lock
    await expect(signIn({ email: mail("lock"), password: "wrong-password-1" }, t0)).rejects.toThrow(/Too many failed attempts/);
    // even the right password is refused while locked
    const inTenMinutes = new Date(t0.getTime() + 10 * 60 * 1000);
    await expect(signIn({ email: mail("lock"), password: PASSWORD }, inTenMinutes)).rejects.toThrow(/Too many failed attempts/);
    // after 15 minutes it works again
    const later = new Date(t0.getTime() + (LOCK_MINUTES * 60 + 5) * 1000);
    await expect(signIn({ email: mail("lock"), password: PASSWORD }, later)).resolves.toMatchObject({ user: { email: lower(mail("lock")) } });
  });

  it("a successful sign-in resets the failed-attempt counter", async () => {
    const acc = await newAccount("reset-count");
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) {
      await signIn({ email: mail("reset-count"), password: "wrong-password-1" }).catch(() => {});
    }
    await signIn({ email: mail("reset-count"), password: PASSWORD });
    const [row] = await db.select().from(users).where(eq(users.id, acc.user.id));
    expect(row.failedLoginAttempts).toBe(0);
    // four more wrong attempts do not lock, because the count started again
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) {
      await signIn({ email: mail("reset-count"), password: "wrong-password-1" }).catch(() => {});
    }
    await expect(signIn({ email: mail("reset-count"), password: PASSWORD })).resolves.toBeTruthy();
  });

  it("a deactivated user cannot sign in, and a session they had stops working", async () => {
    const acc = await newAccount("deact");
    const { token } = await signIn({ email: mail("deact"), password: PASSWORD });
    await db.update(users).set({ status: "deactivated" }).where(eq(users.id, acc.user.id));
    expect(await getUserForToken(token)).toBeNull();
    await expect(signIn({ email: mail("deact"), password: PASSWORD })).rejects.toThrow("Wrong email or password");
  });
});

describe("two organisations", () => {
  it("each signs up and the signed-in user can only see their own organisation's data", async () => {
    const a = await newAccount("orgA");
    const b = await newAccount("orgB");
    expect(a.organization.id).not.toBe(b.organization.id);

    await withTenant(a.organization.id, (tx) => tx.insert(donors).values({ organizationId: a.organization.id, name: "Donor of A" }));
    await withTenant(b.organization.id, (tx) => tx.insert(donors).values({ organizationId: b.organization.id, name: "Donor of B" }));

    const sa = await signIn({ email: mail("orgA"), password: PASSWORD });
    const sb = await signIn({ email: mail("orgB"), password: PASSWORD });
    const meA = await getUserForToken(sa.token);
    const meB = await getUserForToken(sb.token);

    const seenByA = await withTenant(meA!.organizationId, (tx) => tx.select().from(donors));
    const seenByB = await withTenant(meB!.organizationId, (tx) => tx.select().from(donors));
    expect(seenByA.map((d) => d.name)).toEqual(["Donor of A"]);
    expect(seenByB.map((d) => d.name)).toEqual(["Donor of B"]);
  });
});

describe("forgot and reset password", () => {
  const linkToken = (m: EmailMessage) => new URL(/https?:\/\/\S+/.exec(m.text)![0]).searchParams.get("token")!;

  it("emails a link for a known address, and says nothing different for an unknown one", async () => {
    await newAccount("fp1");
    await requestPasswordReset({ email: mail("fp1") });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(lower(mail("fp1")));
    expect(sent[0].text).toContain("/reset-password?token=");

    await expect(requestPasswordReset({ email: mail("nobody-here") })).resolves.toBeUndefined();
    expect(sent).toHaveLength(1); // nothing sent, and no error either
  });

  it("stores only a hash of the token", async () => {
    const acc = await newAccount("fp2");
    await requestPasswordReset({ email: mail("fp2") });
    const token = linkToken(sent[0]);
    const rows = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, acc.user.id));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("sets the new password, works once, signs everyone out and clears the lock", async () => {
    const acc = await newAccount("fp3");
    const { token: sessionToken } = await signIn({ email: mail("fp3"), password: PASSWORD });
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) await signIn({ email: mail("fp3"), password: "wrong-password-1" }).catch(() => {});

    await requestPasswordReset({ email: mail("fp3") });
    const token = linkToken(sent[0]);
    await resetPassword({ token, password: "brand-new-password" });

    const [row] = await db.select().from(users).where(eq(users.id, acc.user.id));
    expect(await verifyPassword("brand-new-password", row.passwordHash)).toBe(true);
    expect(await verifyPassword(PASSWORD, row.passwordHash)).toBe(false);
    expect(row.lockedUntil).toBeNull();
    expect(await getUserForToken(sessionToken)).toBeNull(); // old sessions ended
    await expect(signIn({ email: mail("fp3"), password: "brand-new-password" })).resolves.toBeTruthy();

    // the link cannot be used a second time
    await expect(resetPassword({ token, password: "another-new-password" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("refuses an expired link, an invented link, and a weak password without using the link up", async () => {
    await newAccount("fp4");
    const t0 = new Date();
    await requestPasswordReset({ email: mail("fp4") }, t0);
    const token = linkToken(sent[0]);

    const afterAnHour = new Date(t0.getTime() + 61 * 60 * 1000);
    await expect(resetPassword({ token, password: "brand-new-password" }, afterAnHour)).rejects.toMatchObject({ code: "invalid" });
    await expect(resetPassword({ token: "invented-token", password: "brand-new-password" })).rejects.toMatchObject({ code: "invalid" });

    await expect(resetPassword({ token, password: "short" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(resetPassword({ token, password: "brand-new-password" }, new Date(t0.getTime() + 60 * 1000))).resolves.toBeUndefined();
  });

  it("a newer request cancels the older link", async () => {
    await newAccount("fp5");
    await requestPasswordReset({ email: mail("fp5") });
    await requestPasswordReset({ email: mail("fp5") });
    const [oldMail, newMail] = sent;
    await expect(resetPassword({ token: linkToken(oldMail), password: "brand-new-password" })).rejects.toMatchObject({ code: "invalid" });
    await expect(resetPassword({ token: linkToken(newMail), password: "brand-new-password" })).resolves.toBeUndefined();
  });

  it("a deactivated user cannot reset their way back in", async () => {
    const acc = await newAccount("fp6");
    await requestPasswordReset({ email: mail("fp6") });
    const token = linkToken(sent[0]);
    await db.update(users).set({ status: "deactivated" }).where(eq(users.id, acc.user.id));
    await expect(resetPassword({ token, password: "brand-new-password" })).rejects.toMatchObject({ code: "invalid" });
    sent.length = 0;
    await requestPasswordReset({ email: mail("fp6") });
    expect(sent).toHaveLength(0);
  });
});
