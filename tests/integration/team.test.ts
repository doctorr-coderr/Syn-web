import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { invitations, organizations, sessions, users } from "../../src/server/db/schema";
import {
  acceptInvitation, createInvitation, listPendingInvitations, previewInvitation, revokeInvitation,
} from "../../src/server/team/invitations";
import { changeRole, deactivateUser, listMembers } from "../../src/server/team/members";
import { inviteMember } from "../../src/server/team/invite";
import { setEmailSender, ConsoleEmailSender, type EmailMessage } from "../../src/server/adapters/email";
import { AppError } from "../../src/server/http/errors";
import { hashToken } from "../../src/server/auth/token";

const tag = `team${Date.now()}`;
const orgIds: string[] = [];
let n = 0;

async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: "Org", slug: `${tag}-${++n}` }).returning();
  orgIds.push(o.id);
  return o.id;
}
async function mkUser(orgId: string, role: "admin" | "finance" | "fundraiser" | "viewer" = "viewer") {
  const [u] = await db.insert(users)
    .values({ organizationId: orgId, email: `${tag}-${++n}@example.com`, passwordHash: "hash", role })
    .returning();
  return u;
}
const code = async (p: Promise<unknown>) => {
  try { await p; return "no error"; } catch (e) { return e instanceof AppError ? e.code : `other: ${String(e)}`; }
};

afterAll(async () => {
  if (orgIds.length) {
    const us = await db.select({ id: users.id }).from(users).where(inArray(users.organizationId, orgIds));
    if (us.length) await db.delete(sessions).where(inArray(sessions.userId, us.map((u) => u.id)));
    await db.delete(invitations).where(inArray(invitations.organizationId, orgIds));
    await db.delete(users).where(inArray(users.organizationId, orgIds));
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
  }
  await pool.end();
});

describe("invitations", () => {
  it("creates a pending invitation valid for 7 days, storing only the token hash", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin");
    const { invitation, token } = await createInvitation({ organizationId: org, invitedBy: admin.id, email: "  New.Person@Example.com ", role: "fundraiser" });
    expect(invitation.email).toBe("new.person@example.com");
    expect(invitation.tokenHash).toBe(hashToken(token));
    expect(invitation.tokenHash).not.toBe(token);
    const days = (invitation.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99); expect(days).toBeLessThanOrEqual(7);
    expect(await listPendingInvitations(org)).toHaveLength(1);
  });

  it("rejects a bad email and a bad role", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin");
    expect(await code(createInvitation({ organizationId: org, invitedBy: admin.id, email: "nope", role: "viewer" }))).toBe("invalid");
    expect(await code(createInvitation({ organizationId: org, invitedBy: admin.id, email: "a@b.co", role: "boss" as never }))).toBe("invalid");
  });

  it("refuses an email that already has an account", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin"); const other = await mkOrg(); const u = await mkUser(other);
    expect(await code(createInvitation({ organizationId: org, invitedBy: admin.id, email: u.email, role: "viewer" }))).toBe("conflict");
  });

  it("accepting creates the user with the invited role and the link works only once", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin");
    const email = `${tag}-acc@example.com`;
    const { token } = await createInvitation({ organizationId: org, invitedBy: admin.id, email, role: "finance" });
    const p = await previewInvitation(token);
    expect(p).toMatchObject({ email, role: "finance", organizationName: "Org" });
    const user = await acceptInvitation({ token, passwordHash: "argon-hash" });
    expect(user).toMatchObject({ organizationId: org, email, role: "finance" });
    expect(await code(acceptInvitation({ token, passwordHash: "x" }))).toBe("not_found");
    expect(await code(previewInvitation(token))).toBe("not_found");
    expect(await listPendingInvitations(org)).toHaveLength(0);
  });

  it("an expired invitation cannot be used", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin");
    const { invitation, token } = await createInvitation({ organizationId: org, invitedBy: admin.id, email: `${tag}-exp@example.com`, role: "viewer" });
    await db.update(invitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invitations.id, invitation.id));
    expect(await code(previewInvitation(token))).toBe("not_found");
    expect(await code(acceptInvitation({ token, passwordHash: "x" }))).toBe("not_found");
  });

  it("a revoked invitation cannot be used, and a new one replaces the old", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin");
    const email = `${tag}-rev@example.com`;
    const first = await createInvitation({ organizationId: org, invitedBy: admin.id, email, role: "viewer" });
    const second = await createInvitation({ organizationId: org, invitedBy: admin.id, email, role: "finance" });
    expect(await code(acceptInvitation({ token: first.token, passwordHash: "x" }))).toBe("not_found");
    expect(await listPendingInvitations(org)).toHaveLength(1);
    await revokeInvitation(org, second.invitation.id);
    expect(await code(acceptInvitation({ token: second.token, passwordHash: "x" }))).toBe("not_found");
  });

  it("another organisation cannot revoke it", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin"); const other = await mkOrg();
    const { invitation } = await createInvitation({ organizationId: org, invitedBy: admin.id, email: `${tag}-x@example.com`, role: "viewer" });
    expect(await code(revokeInvitation(other, invitation.id))).toBe("not_found");
  });

  it("if the account is created some other way first, accepting fails and the link stays unused", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin");
    const email = `${tag}-race@example.com`;
    const { token } = await createInvitation({ organizationId: org, invitedBy: admin.id, email, role: "viewer" });
    await db.insert(users).values({ organizationId: await mkOrg(), email, passwordHash: "h", role: "viewer" });
    expect(await code(acceptInvitation({ token, passwordHash: "x" }))).toBe("conflict");
    expect((await previewInvitation(token)).email).toBe(email); // rolled back, still valid
  });

  it("two simultaneous accepts create exactly one user", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin");
    const { token } = await createInvitation({ organizationId: org, invitedBy: admin.id, email: `${tag}-two@example.com`, role: "viewer" });
    const r = await Promise.allSettled([acceptInvitation({ token, passwordHash: "a" }), acceptInvitation({ token, passwordHash: "b" })]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });
});

describe("inviteMember", () => {
  it("emails a link that works, and returns the same link to the admin", async () => {
    const sent: EmailMessage[] = [];
    setEmailSender({ send: async (m) => void sent.push(m) });
    try {
      const org = await mkOrg(); const admin = await mkUser(org, "admin");
      const email = `${tag}-mail@example.com`;
      const { invitation, link } = await inviteMember({ organizationId: org, invitedBy: admin.id, email, role: "fundraiser" });
      expect(sent).toHaveLength(1);
      expect(sent[0].to).toBe(email);
      expect(sent[0].text).toContain(link);
      expect(Object.keys(invitation)).not.toContain("tokenHash");
      const token = link.split("/invite/")[1];
      expect(await previewInvitation(token)).toMatchObject({ email, role: "fundraiser" });
    } finally {
      setEmailSender(new ConsoleEmailSender());
    }
  });
});

describe("members", () => {
  it("lists only this organisation's people and never the password hash", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const ua = await mkUser(a, "admin"); await mkUser(b, "admin");
    const list = await listMembers(a);
    expect(list.map((m) => m.id)).toEqual([ua.id]);
    expect(Object.keys(list[0])).not.toContain("passwordHash");
  });

  it("changes a role, but not for someone in another organisation", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    await mkUser(a, "admin"); const v = await mkUser(a, "viewer"); const foreign = await mkUser(b, "viewer");
    expect((await changeRole({ organizationId: a, userId: v.id, role: "finance" })).role).toBe("finance");
    expect(await code(changeRole({ organizationId: a, userId: foreign.id, role: "admin" }))).toBe("not_found");
    expect((await db.select().from(users).where(eq(users.id, foreign.id)))[0].role).toBe("viewer");
  });

  it("cannot demote the last active admin, but can once another admin exists", async () => {
    const org = await mkOrg(); const a1 = await mkUser(org, "admin");
    expect(await code(changeRole({ organizationId: org, userId: a1.id, role: "viewer" }))).toBe("conflict");
    const a2 = await mkUser(org, "admin");
    expect((await changeRole({ organizationId: org, userId: a1.id, role: "viewer" })).role).toBe("viewer");
    expect(await code(changeRole({ organizationId: org, userId: a2.id, role: "viewer" }))).toBe("conflict");
  });

  it("deactivating deletes the user's sessions", async () => {
    const org = await mkOrg(); const admin = await mkUser(org, "admin"); const v = await mkUser(org, "viewer");
    await db.insert(sessions).values([
      { userId: v.id, tokenHash: `${tag}-s1`, expiresAt: new Date(Date.now() + 1e6) },
      { userId: v.id, tokenHash: `${tag}-s2`, expiresAt: new Date(Date.now() + 1e6) },
    ]);
    await deactivateUser({ organizationId: org, actorId: admin.id, userId: v.id });
    expect((await db.select().from(users).where(eq(users.id, v.id)))[0].status).toBe("deactivated");
    expect(await db.select().from(sessions).where(eq(sessions.userId, v.id))).toHaveLength(0);
    // repeating is harmless
    await deactivateUser({ organizationId: org, actorId: admin.id, userId: v.id });
  });

  it("cannot deactivate yourself, the last admin, or a user from another organisation", async () => {
    const org = await mkOrg(); const other = await mkOrg();
    const a1 = await mkUser(org, "admin"); const a2 = await mkUser(org, "admin"); const foreign = await mkUser(other, "viewer");
    expect(await code(deactivateUser({ organizationId: org, actorId: a1.id, userId: a1.id }))).toBe("invalid");
    expect(await code(deactivateUser({ organizationId: org, actorId: a1.id, userId: foreign.id }))).toBe("not_found");
    await deactivateUser({ organizationId: org, actorId: a1.id, userId: a2.id });
    const solo = await mkOrg(); const only = await mkUser(solo, "admin"); const other2 = await mkUser(solo, "viewer");
    expect(await code(deactivateUser({ organizationId: solo, actorId: other2.id, userId: only.id }))).toBe("conflict");
  });

  it("two admins deactivating each other at the same moment: exactly one succeeds", async () => {
    const org = await mkOrg(); const a = await mkUser(org, "admin"); const b = await mkUser(org, "admin");
    const r = await Promise.allSettled([
      deactivateUser({ organizationId: org, actorId: a.id, userId: b.id }),
      deactivateUser({ organizationId: org, actorId: b.id, userId: a.id }),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const active = (await listMembers(org)).filter((m) => m.status === "active" && m.role === "admin");
    expect(active).toHaveLength(1);
  });
});
