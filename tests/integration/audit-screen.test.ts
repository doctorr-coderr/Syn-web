// AU-01: the audit screen's data and CSV. AU-02: every wired action writes exactly one entry in the same transaction.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { Pool } from "pg";

// A switch that makes the audit write fail, to prove the change and its entry are saved together or not at all.
const audit = vi.hoisted(() => ({ fail: false }));
vi.mock("../../src/server/audit", async (orig) => {
  const real = await orig<typeof import("../../src/server/audit")>();
  return { ...real, writeAudit: (...a: Parameters<typeof real.writeAudit>) => { if (audit.fail) throw new Error("forced audit failure"); return real.writeAudit(...a); } };
});
const createConnectedAccount = vi.fn();
vi.mock("../../src/server/adapters/stripe/connect", () => ({
  createConnectedAccount: (...a: unknown[]) => createConnectedAccount(...a),
  createOnboardingLink: async () => "https://connect.stripe.com/setup/e/abc",
}));

import { db, pool } from "../../src/server/db/client";
import { invitations, organizations, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { writeAudit, AUDIT_ACTIONS } from "../../src/server/audit";
import { auditCsv } from "../../src/server/audit/csv";
import { auditForExport, listAudit, AUDIT_EXPORT_LIMIT } from "../../src/server/audit/queries";
import { REDACTED, redactSecrets } from "../../src/server/audit/redact";
import { hashPassword } from "../../src/server/auth/password";
import { signIn } from "../../src/server/auth/sign-in";
import { signOut } from "../../src/server/auth/sign-out";
import { getUserForToken } from "../../src/server/auth/session";
import { AppError } from "../../src/server/http/errors";
import { getOrgDetails, updateOrgDetails } from "../../src/server/org/details";
import { applyAccountUpdate, createConnectLink } from "../../src/server/org/stripe-connect";
import { can } from "../../src/server/permissions";
import { createInvitation, revokeInvitation } from "../../src/server/team/invitations";
import { changeRole, deactivateUser, reactivateUser } from "../../src/server/team/members";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `aus${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
const PASSWORD = "a-long-test-password";
let passwordHash: string;

async function mkOrg(extra: Partial<typeof organizations.$inferInsert> = {}) {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, ...extra }).returning();
  orgIds.push(o.id);
  return o.id;
}
async function mkUser(orgId: string, role: "admin" | "finance" | "fundraiser" | "viewer" = "admin", email = `${tag}-${++n}@example.com`) {
  passwordHash ??= await hashPassword(PASSWORD);
  const [u] = await db.insert(users).values({ organizationId: orgId, email, passwordHash, role }).returning();
  return u;
}
const entries = async (orgId: string, input: Record<string, unknown> = {}) => (await listAudit(orgId, { pageSize: 100, ...input })).entries;
const actions = async (orgId: string) => (await entries(orgId)).map((e) => e.action);
// A ZodError is what the route's error handler turns into a 400, so it counts as "invalid" here.
const code = async (p: Promise<unknown>) => {
  try { await p; return "no error"; } catch (e) {
    if (e instanceof AppError) return e.code;
    return (e as Error).name === "ZodError" ? "invalid" : `other: ${(e as Error).message}`;
  }
};

const ownerPool = new Pool({ connectionString: process.env.DATABASE_OWNER_URL });
const setTime = (orgId: string, action: string, at: string) =>
  ownerPool.query("update audit_log set created_at = $3::timestamptz where organization_id = $1 and action = $2", [orgId, action, at]);

beforeEach(() => { audit.fail = false; createConnectedAccount.mockReset(); });
afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await ownerPool.end(); await pool.end(); });

describe("AU-01 the audit screen's data", () => {
  it("filters by action, kind of record, person, system and dates, and never shows another organisation's entries", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const alice = await mkUser(a); const bob = await mkUser(a, "finance");
    const put = (orgId: string, actorUserId: string | null, action: (typeof AUDIT_ACTIONS)[number], entityType: "gift" | "user" | "campaign") =>
      withTenant(orgId, (tx) => writeAudit(tx, { organizationId: orgId, actorUserId, action, entityType }));
    await put(a, alice.id, "gift.voided", "gift");
    await put(a, bob.id, "campaign.published", "campaign");
    await put(a, null, "gift.status_changed", "gift");
    await put(b, null, "gift.voided", "gift");
    // The app role cannot change audit rows (by design), so the owner role sets the times the date filters are tested with.
    await setTime(a, "gift.voided", "2026-03-10T12:00:00Z");
    await setTime(a, "campaign.published", "2026-03-15T12:00:00Z");
    await setTime(a, "gift.status_changed", "2026-03-20T23:59:59Z");

    expect((await entries(a)).map((e) => e.action)).toEqual(["gift.status_changed", "campaign.published", "gift.voided"]); // newest first
    expect((await entries(a, { action: "gift.voided" })).map((e) => e.action)).toEqual(["gift.voided"]);
    expect((await entries(a, { entityType: "gift" }))).toHaveLength(2);
    expect((await entries(a, { actorId: bob.id })).map((e) => e.action)).toEqual(["campaign.published"]);
    expect((await entries(a, { actorId: "system" })).map((e) => e.action)).toEqual(["gift.status_changed"]);
    // both ends of the date range are included, whole days, in UTC
    expect((await entries(a, { from: "2026-03-15", to: "2026-03-20" })).map((e) => e.action)).toEqual(["gift.status_changed", "campaign.published"]);
    expect(await entries(a, { from: "2026-03-21" })).toHaveLength(0);
    // the other organisation sees only its own, and cannot filter its way to A's person
    expect((await entries(b)).every((e) => e.actorEmail === null)).toBe(true);
    expect(await entries(b, { actorId: alice.id })).toHaveLength(0);
    expect(((await listAudit(b)).total)).toBe(1);
  });

  it("pages 50 at a time, and refuses a start date after the end date or a date that does not exist", async () => {
    const o = await mkOrg(); const u = await mkUser(o);
    await withTenant(o, async (tx) => { for (let i = 0; i < 120; i++) await writeAudit(tx, { organizationId: o, actorUserId: u.id, action: "gift.voided", entityType: "gift" }); });
    const p1 = await listAudit(o); const p3 = await listAudit(o, { page: 3 });
    expect([p1.entries.length, p1.pageSize, p1.total, p3.entries.length]).toEqual([50, 50, 120, 20]);
    expect(new Set([...(await listAudit(o, { page: 2 })).entries.map((e) => e.id), ...p1.entries.map((e) => e.id)]).size).toBe(100);
    expect(await code(listAudit(o, { from: "2026-05-02", to: "2026-05-01" }))).toBe("invalid");
    expect(await code(listAudit(o, { from: "2026-13-45" }))).toBe("invalid");
    expect(await code(listAudit(o, { actorId: "not-a-uuid" }))).toBe("invalid");
  });

  it("is for admins only", () => {
    expect(can("admin", "audit.view")).toBe(true);
    for (const role of ["finance", "fundraiser", "viewer"]) expect(can(role, "audit.view")).toBe(false);
  });

  it("the CSV defuses formulas in names and reasons, hides secrets and keeps the before and after values", async () => {
    const o = await mkOrg();
    const evil = await mkUser(o, "admin", `=HYPERLINK("http://evil")@example.com`);
    await withTenant(o, (tx) => writeAudit(tx, {
      organizationId: o, actorUserId: evil.id, action: "gift.voided", entityType: "gift", reason: "=SUM(A1:A9)",
      before: { status: "succeeded", password: "hunter2" }, after: { status: "voided", nested: { apiKey: "syn_live_abcdefghijklmnopqrstuvwxyz123456" }, note: "whsec_abc123" },
    }));
    const { entries: rows } = await auditForExport(o);
    const csv = auditCsv(rows);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")@example.com"`); // apostrophe in front, quotes doubled
    expect(csv).toContain("'=SUM(A1:A9)");
    expect(csv).not.toMatch(/(^|,)=/m);
    expect(csv).toContain("succeeded");
    for (const secret of ["hunter2", "syn_live_abcdefghijklmnopqrstuvwxyz123456", "whsec_abc123"]) expect(csv).not.toContain(secret);
    expect(csv).toContain(REDACTED);
    expect(AUDIT_EXPORT_LIMIT).toBe(50_000);
    expect((await auditForExport(o)).truncated).toBe(false);
  });

  it("hides secret-looking values however deep, and leaves the API key prefix alone", () => {
    expect(redactSecrets({ a: 1, passwordHash: "x", list: [{ token: "t", ok: "yes" }], keyPrefix: "syn_live_ab12", k: "syn_live_ABCDEFGHIJ123456" }))
      .toEqual({ a: 1, passwordHash: REDACTED, list: [{ token: REDACTED, ok: "yes" }], keyPrefix: "syn_live_ab12", k: REDACTED });
  });
});


describe("AU-02 each wired action writes exactly one entry, in the same transaction", () => {
  it("sign-in writes one entry; a wrong password or unknown email writes nothing and never stores the typed email", async () => {
    const o = await mkOrg(); const u = await mkUser(o);
    const typed = `${tag}-stranger@example.com`;
    await code(signIn({ email: typed, password: "nope-nope-nope-nope" }));
    await code(signIn({ email: u.email, password: "wrong-password-here" }));
    expect(await entries(o)).toHaveLength(0);
    const ok = await signIn({ email: u.email, password: PASSWORD });
    const e = await entries(o);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ action: "auth.sign_in", actorEmail: u.email, entityType: "user", entityId: u.id });
    expect(JSON.stringify(e)).not.toContain(typed);
    expect(await getUserForToken(ok.token)).not.toBeNull();
  });

  it("sign-in saves the session and its entry together: if the entry fails there is no session", async () => {
    const o = await mkOrg(); const u = await mkUser(o);
    audit.fail = true;
    expect(await code(signIn({ email: u.email, password: PASSWORD }))).toMatch(/forced audit failure/);
    audit.fail = false;
    expect(await entries(o)).toHaveLength(0);
    const { sessions } = await import("../../src/server/db/schema");
    expect(await db.select().from(sessions).where(eq(sessions.userId, u.id))).toHaveLength(0);
  });

  it("sign-out writes one entry; a second sign-out, an unknown token or no token write none", async () => {
    const o = await mkOrg(); const u = await mkUser(o);
    const { token } = await signIn({ email: u.email, password: PASSWORD });
    await signOut(token);
    await signOut(token);
    await signOut("not-a-real-token");
    await signOut(undefined);
    expect(await getUserForToken(token)).toBeNull();
    expect(await actions(o)).toEqual(["auth.sign_out", "auth.sign_in"]);
  });

  it("team changes each write one entry with before and after; changes that change nothing, or fail, write none", async () => {
    const o = await mkOrg(); const admin = await mkUser(o); const member = await mkUser(o, "viewer");
    await changeRole({ organizationId: o, userId: member.id, role: "finance", actorId: admin.id });
    await changeRole({ organizationId: o, userId: member.id, role: "finance", actorId: admin.id }); // no change, no entry
    await deactivateUser({ organizationId: o, actorId: admin.id, userId: member.id });
    await deactivateUser({ organizationId: o, actorId: admin.id, userId: member.id }); // already deactivated
    await reactivateUser({ organizationId: o, userId: member.id, actorId: admin.id });
    const { invitation, token } = await createInvitation({ organizationId: o, invitedBy: admin.id, email: "New.Person@Example.com", role: "viewer" });
    await revokeInvitation(o, invitation.id, admin.id);

    // refused changes write nothing
    const before = (await entries(o)).length;
    expect(await code(deactivateUser({ organizationId: o, actorId: member.id, userId: admin.id }))).toBe("conflict"); // the last admin
    expect(await code(changeRole({ organizationId: o, userId: admin.id, role: "viewer", actorId: member.id }))).toBe("conflict");
    expect(await code(revokeInvitation(o, invitation.id, admin.id))).toBe("not_found");
    expect(await code(changeRole({ organizationId: o, userId: "00000000-0000-4000-8000-000000000000", role: "viewer" }))).toBe("not_found");
    expect((await entries(o)).length).toBe(before);

    const e = await entries(o);
    expect(e.map((x) => x.action)).toEqual(["team.invitation_revoked", "team.invited", "team.reactivated", "team.deactivated", "team.role_changed"]);
    const byAction = Object.fromEntries(e.map((x) => [x.action, x]));
    expect(byAction["team.role_changed"]).toMatchObject({ before: { role: "viewer" }, after: { role: "finance" }, actorEmail: admin.email, entityId: member.id });
    expect(byAction["team.deactivated"]).toMatchObject({ before: { status: "active" }, after: { status: "deactivated" } });
    expect(byAction["team.reactivated"]).toMatchObject({ before: { status: "deactivated" }, after: { status: "active" } });
    expect(byAction["team.invited"]).toMatchObject({ entityType: "invitation", after: { email: "new.person@example.com", role: "viewer" } });
    // the invitation link token and its hash are never written
    const [inv] = await db.select().from(invitations).where(eq(invitations.id, invitation.id));
    const text = JSON.stringify(e);
    expect(text).not.toContain(token);
    expect(text).not.toContain(inv.tokenHash);
  });

  it("if the audit write fails, the team change is undone", async () => {
    const o = await mkOrg(); const admin = await mkUser(o); const member = await mkUser(o, "viewer");
    audit.fail = true;
    expect(await code(changeRole({ organizationId: o, userId: member.id, role: "admin", actorId: admin.id }))).toMatch(/forced/);
    expect(await code(deactivateUser({ organizationId: o, actorId: admin.id, userId: member.id }))).toMatch(/forced/);
    expect(await code(createInvitation({ organizationId: o, invitedBy: admin.id, email: "x@example.com", role: "viewer" }))).toMatch(/forced/);
    audit.fail = false;
    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row).toMatchObject({ role: "viewer", status: "active" });
    expect(await db.select().from(invitations).where(eq(invitations.organizationId, o))).toHaveLength(0);
    expect(await entries(o)).toHaveLength(0);
  });

  it("settings changes write one entry with only the fields that changed; a repeat or a failure writes none", async () => {
    const o = await mkOrg(); const admin = await mkUser(o);
    await updateOrgDetails(o, { legalName: "Helping Hands Inc", taxId: "12-3456789" }, admin.id);
    await updateOrgDetails(o, { legalName: "Helping Hands Inc" }, admin.id); // same value
    await updateOrgDetails(o, { address: "1 Main St", taxId: "99-9999999" }, admin.id);
    audit.fail = true;
    expect(await code(updateOrgDetails(o, { legalName: "Changed" }, admin.id))).toMatch(/forced/);
    audit.fail = false;
    expect((await getOrgDetails(o)).legalName).toBe("Helping Hands Inc"); // rolled back
    const e = await entries(o);
    expect(e.map((x) => x.action)).toEqual(["org.settings_changed", "org.settings_changed"]);
    expect(e[1]).toMatchObject({ before: { legalName: null, taxId: null }, after: { legalName: "Helping Hands Inc", taxId: "12-3456789" }, entityType: "organization" });
    expect(e[0]).toMatchObject({ before: { address: null, taxId: "12-3456789" }, after: { address: "1 Main St", taxId: "99-9999999" } });
  });

  it("the Stripe connection state: one entry when the link creates the account, one when the account becomes ready, none for repeats", async () => {
    const o = await mkOrg(); const admin = await mkUser(o);
    createConnectedAccount.mockResolvedValue(`acct_${tag}_1`);
    await createConnectLink(o, "https://syn.test", admin.id);
    await createConnectLink(o, "https://syn.test", admin.id); // account already there
    await withTenant(o, async (tx) => {
      expect(await applyAccountUpdate(tx, o, `acct_${tag}_1`, true)).toBe(true);
      expect(await applyAccountUpdate(tx, o, `acct_${tag}_1`, true)).toBe(true); // same state again
      expect(await applyAccountUpdate(tx, o, `acct_${tag}_other`, true)).toBe(false); // not this organisation's account
    });
    const e = await entries(o);
    expect(e.map((x) => [x.action, x.before, x.after, x.actorEmail])).toEqual([
      ["org.settings_changed", { stripeConnection: "onboarding" }, { stripeConnection: "connected" }, null],
      ["org.settings_changed", { stripeConnection: "not_connected" }, { stripeConnection: "onboarding" }, admin.email],
    ]);
    expect(JSON.stringify(e)).not.toContain("acct_"); // the Stripe account id is not written
  });
});
