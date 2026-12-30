import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { jobs, receipts } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { setEmailSender } from "../../src/server/adapters/email";
import { enqueueJob } from "../../src/server/jobs/queue";
import { jobsSecretMatches } from "../../src/server/jobs/secret";
import { triggerJobs } from "../../src/server/jobs/trigger";
import { runDueJobs } from "../../src/server/jobs/worker";
import { getReceiptsForGift } from "../../src/server/receipts/receipts";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";
import { FakeEmailSender, makeFixtures, makeTag } from "../helpers/receipt-fixtures";

const tag = makeTag("jb");
const fx = makeFixtures(tag);
const fake = new FakeEmailSender();

beforeAll(() => setEmailSender(fake));
afterEach(() => {
  fake.sent = [];
  fake.failNext = 0;
  vi.unstubAllEnvs();
});
afterAll(async () => {
  setEmailSender(null);
  await purgeOrganisations(fx.orgIds);
  await closeOwnerPool();
  await pool.end();
});

/** The way the webhook queues the work (the contract in docs/PHASE5.md). */
const queueReceipt = (orgId: string, giftId: string, dedupeKey = `issue_receipt:${giftId}`) =>
  withTenant(orgId, (tx) => enqueueJob(tx, { type: "issue_receipt", organizationId: orgId, payload: { giftId }, dedupeKey }));
const jobFor = async (dedupeKey: string) => (await db.select().from(jobs).where(eq(jobs.dedupeKey, dedupeKey)))[0];
const makeDue = (id: string) => db.update(jobs).set({ runAt: new Date(Date.now() - 1000) }).where(eq(jobs.id, id));
/** A donor, an online gift Stripe confirmed, and its queued job. */
async function onlineGiftWithJob(orgId: string) {
  const donor = await fx.mkDonor(orgId);
  const gift = await fx.mkOnlineGift(orgId, { donorId: donor.id });
  await queueReceipt(orgId, gift.id);
  return { donor, gift };
}

describe("automatic receipts (FR-038)", () => {
  it("an online gift's job issues ONE receipt and sends ONE email with the PDF attached", async () => {
    const org = await fx.mkOrg();
    const { donor, gift } = await onlineGiftWithJob(org.id);

    const summary = await runDueJobs({ onlyOrganizations: [org.id] });
    expect(summary).toEqual({ claimed: 1, done: 1, retried: 0, failed: 0 });

    const [receipt] = await getReceiptsForGift(org.id, gift.id);
    expect(receipt).toMatchObject({ numberText: "R-000001", version: 1, emailStatus: "sent", issuedBy: null });
    const mails = fake.to(donor.email!);
    expect(mails).toHaveLength(1);
    expect(mails[0].attachments![0]).toMatchObject({ filename: "receipt-R-000001.pdf", contentType: "application/pdf" });
    expect(Buffer.from(mails[0].attachments![0].content).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await jobFor(`issue_receipt:${gift.id}`)).status).toBe("done");
  });

  it("a second job for the same gift creates no second receipt and sends no second email", async () => {
    const org = await fx.mkOrg();
    const { donor, gift } = await onlineGiftWithJob(org.id);
    await runDueJobs({ onlyOrganizations: [org.id] });

    await queueReceipt(org.id, gift.id, `again:${gift.id}`); // a different key, so it really is a second job
    const summary = await runDueJobs({ onlyOrganizations: [org.id] });
    expect(summary.done).toBe(1);
    expect(await getReceiptsForGift(org.id, gift.id)).toHaveLength(1);
    expect(fake.to(donor.email!)).toHaveLength(1);
  });

  it("queuing the same gift twice with the same key makes one job (so the webhook arriving twice is harmless)", async () => {
    const org = await fx.mkOrg();
    const gift = await fx.mkOnlineGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    expect(await queueReceipt(org.id, gift.id)).toBe(true);
    expect(await queueReceipt(org.id, gift.id)).toBe(false);
    await runDueJobs({ onlyOrganizations: [org.id] });
    expect(fake.sent).toHaveLength(1);
  });

  it("a gift that was refunded or voided after the job was queued needs no receipt; the job finishes quietly", async () => {
    const org = await fx.mkOrg();
    const gift = await fx.mkOnlineGift(org.id, { donorId: (await fx.mkDonor(org.id)).id, status: "refunded" });
    await queueReceipt(org.id, gift.id);
    const summary = await runDueJobs({ onlyOrganizations: [org.id] });
    expect(summary).toMatchObject({ claimed: 1, done: 1, failed: 0 });
    expect(await getReceiptsForGift(org.id, gift.id)).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
    expect((await jobFor(`issue_receipt:${gift.id}`)).lastError).toContain("skipped");
  });

  it("a donor without an email still gets a receipt, nothing is sent, and the job is done", async () => {
    const org = await fx.mkOrg();
    const gift = await fx.mkOnlineGift(org.id); // no donor
    await queueReceipt(org.id, gift.id);
    expect(await runDueJobs({ onlyOrganizations: [org.id] })).toMatchObject({ done: 1, failed: 0 });
    expect((await getReceiptsForGift(org.id, gift.id))[0].emailStatus).toBe("no_email");
    expect(fake.sent).toHaveLength(0);
  });

  it("triggerJobs() returns at once without throwing, and the work still happens", async () => {
    const org = await fx.mkOrg();
    const { gift } = await onlineGiftWithJob(org.id);
    expect(() => triggerJobs()).not.toThrow();
    expect(triggerJobs()).toBeUndefined();
    for (let i = 0; i < 100 && (await getReceiptsForGift(org.id, gift.id)).length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(await getReceiptsForGift(org.id, gift.id)).toHaveLength(1);
  });
});

describe("retries", () => {
  it("a failing email is retried later with growing delays (1, 5, 15, 60 minutes) and ends 'failed' after five attempts", async () => {
    const org = await fx.mkOrg();
    const { gift } = await onlineGiftWithJob(org.id);
    const key = `issue_receipt:${gift.id}`;
    fake.failNext = 99;

    const expectedMinutes = [1, 5, 15, 60];
    for (let attempt = 1; attempt <= 4; attempt++) {
      const before = Date.now();
      const s = await runDueJobs({ onlyOrganizations: [org.id] });
      expect(s).toMatchObject({ claimed: 1, retried: 1, failed: 0 });
      const job = await jobFor(key);
      expect(job).toMatchObject({ status: "pending", attempts: attempt });
      expect(job.lastError).toContain("Mail server unavailable");
      const waitedMinutes = (job.runAt.getTime() - before) / 60000;
      expect(waitedMinutes).toBeGreaterThan(expectedMinutes[attempt - 1] - 0.5);
      expect(waitedMinutes).toBeLessThan(expectedMinutes[attempt - 1] + 0.5);
      // not due yet: a run right now does nothing
      expect((await runDueJobs({ onlyOrganizations: [org.id] })).claimed).toBe(0);
      await makeDue(job.id);
    }
    expect(await runDueJobs({ onlyOrganizations: [org.id] })).toMatchObject({ claimed: 1, retried: 0, failed: 1 });
    expect(await jobFor(key)).toMatchObject({ status: "failed", attempts: 5 });
    // The receipt itself exists, marked "failed" for the email, so a person can press "Resend email".
    expect((await getReceiptsForGift(org.id, gift.id))[0]).toMatchObject({ numberText: "R-000001", emailStatus: "failed" });
    expect(fake.sent).toHaveLength(0);
    expect((await runDueJobs({ onlyOrganizations: [org.id] })).claimed).toBe(0); // a failed job is left alone
  });

  it("fails once, then succeeds on the retry: one receipt, one email", async () => {
    const org = await fx.mkOrg();
    const { donor, gift } = await onlineGiftWithJob(org.id);
    fake.failNext = 1;
    await runDueJobs({ onlyOrganizations: [org.id] });
    await makeDue((await jobFor(`issue_receipt:${gift.id}`)).id);
    expect(await runDueJobs({ onlyOrganizations: [org.id] })).toMatchObject({ done: 1, retried: 0 });
    expect(await getReceiptsForGift(org.id, gift.id)).toHaveLength(1);
    expect((await getReceiptsForGift(org.id, gift.id))[0].emailStatus).toBe("sent");
    expect(fake.to(donor.email!)).toHaveLength(1);
    expect((await jobFor(`issue_receipt:${gift.id}`)).status).toBe("done");
  });

  it("missing legal details: the job keeps retrying, and works as soon as the details are added", async () => {
    const org = await fx.mkOrg({ details: false });
    const { gift } = await onlineGiftWithJob(org.id);
    await runDueJobs({ onlyOrganizations: [org.id] });
    const job = await jobFor(`issue_receipt:${gift.id}`);
    expect(job.status).toBe("pending");
    expect(job.lastError).toContain("legal name and tax ID");
    await db.update((await import("../../src/server/db/schema")).organizations)
      .set({ legalName: "Now Filled In", taxId: "55-5555555" })
      .where(eq((await import("../../src/server/db/schema")).organizations.id, org.id));
    await makeDue(job.id);
    expect(await runDueJobs({ onlyOrganizations: [org.id] })).toMatchObject({ done: 1 });
    expect((await getReceiptsForGift(org.id, gift.id))[0].numberText).toBe("R-000001");
  });

  it("an unknown job type is failed after its attempts, never silently dropped", async () => {
    const org = await fx.mkOrg();
    await db.insert(jobs).values({ type: "no_such_job", organizationId: org.id, payload: {}, dedupeKey: `x:${tag}`, maxAttempts: 1 });
    expect(await runDueJobs({ onlyOrganizations: [org.id] })).toMatchObject({ claimed: 1, failed: 1 });
    expect((await jobFor(`x:${tag}`)).lastError).toContain("Unknown job type");
  });

  it("a job left 'running' by a crashed worker is taken again after 10 minutes, not before", async () => {
    const org = await fx.mkOrg();
    const { gift } = await onlineGiftWithJob(org.id);
    const job = await jobFor(`issue_receipt:${gift.id}`);
    await db.update(jobs).set({ status: "running", attempts: 1, updatedAt: new Date() }).where(eq(jobs.id, job.id));
    expect((await runDueJobs({ onlyOrganizations: [org.id] })).claimed).toBe(0); // still looks busy
    await db.update(jobs).set({ updatedAt: new Date(Date.now() - 11 * 60000) }).where(eq(jobs.id, job.id));
    expect(await runDueJobs({ onlyOrganizations: [org.id] })).toMatchObject({ claimed: 1, done: 1 });
    expect(await getReceiptsForGift(org.id, gift.id)).toHaveLength(1);
  });
});

describe("two workers at the same time", () => {
  it("never run one job twice: 25 jobs, each gift gets exactly one receipt and one email", async () => {
    const org = await fx.mkOrg();
    const donors: string[] = [];
    const giftIds: string[] = [];
    for (let i = 0; i < 25; i++) {
      const { donor, gift } = await onlineGiftWithJob(org.id);
      donors.push(donor.email!);
      giftIds.push(gift.id);
    }
    const runs = await Promise.all([
      runDueJobs({ onlyOrganizations: [org.id] }),
      runDueJobs({ onlyOrganizations: [org.id] }),
      runDueJobs({ onlyOrganizations: [org.id] }),
    ]);
    let claimed = runs.reduce((n, r) => n + r.claimed, 0);
    let rest = await runDueJobs({ onlyOrganizations: [org.id] });
    while (rest.claimed > 0) {
      claimed += rest.claimed;
      rest = await runDueJobs({ onlyOrganizations: [org.id] });
    }
    expect(claimed).toBe(25);

    expect(runs.reduce((n, r) => n + r.claimed, 0)).toBeGreaterThanOrEqual(20);
    for (const email of donors) expect(fake.to(email)).toHaveLength(1);
    expect(fake.sent).toHaveLength(25);
    const rows = await withTenant(org.id, (tx) => tx.select().from(receipts).where(inArray(receipts.giftId, giftIds)));
    expect(rows).toHaveLength(25);
    expect(new Set(rows.map((r) => r.number)).size).toBe(25);
    const finished = await db.select().from(jobs).where(inArray(jobs.dedupeKey, giftIds.map((g) => `issue_receipt:${g}`)));
    expect(finished.every((j) => j.status === "done" && j.attempts === 1)).toBe(true);
  });
});

describe("the jobs secret", () => {
  it("matches only the exact secret; a wrong, missing or empty one never matches", () => {
    vi.stubEnv("JOBS_SECRET", "s3cret-value");
    expect(jobsSecretMatches("s3cret-value")).toBe(true);
    expect(jobsSecretMatches("s3cret-valuf")).toBe(false);
    expect(jobsSecretMatches("s3cret")).toBe(false);
    expect(jobsSecretMatches("")).toBe(false);
    expect(jobsSecretMatches(null)).toBe(false);
  });

  it("with no secret configured, nothing matches (not even an empty header)", () => {
    vi.stubEnv("JOBS_SECRET", "");
    expect(jobsSecretMatches("")).toBe(false);
    expect(jobsSecretMatches("anything")).toBe(false);
    expect(jobsSecretMatches(null)).toBe(false);
  });
});
