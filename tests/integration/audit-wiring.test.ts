import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

// The follow-up work after a commit: record what was asked, without needing a running Next.js server.
const refreshed: string[][] = [];
const triggered = vi.fn();
vi.mock("../../src/server/campaigns/cache", () => ({ refreshPublicPage: (...slugs: string[]) => { refreshed.push(slugs); }, campaignTag: (s: string) => `campaign:${s}` }));
vi.mock("../../src/server/jobs/trigger", () => ({ triggerJobs: () => triggered() }));
vi.mock("../../src/server/adapters/stripe/webhooks", async (orig) => ({
  ...(await orig<typeof import("../../src/server/adapters/stripe/webhooks")>()),
  getProcessingFee: vi.fn().mockResolvedValue(333),
  getRecurringPaymentInfo: vi.fn().mockResolvedValue({ paymentIntentId: null, processingFeeCents: null, platformFeeCents: null }),
}));

import { db, pool } from "../../src/server/db/client";
import { gifts, jobs, organizations, users } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { archiveCampaign, createCampaign, publishCampaign } from "../../src/server/campaigns/campaigns";
import { listAudit } from "../../src/server/audit/queries";
import { processProviderEvent } from "../../src/server/payments/webhooks";
import type { ProviderEvent } from "../../src/server/payments/provider";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `aw${Date.now()}`;
const orgIds: string[] = [];
let n = 0, evt = 0;
async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}`, stripeAccountId: `acct_${tag}_${n}` }).returning();
  orgIds.push(o.id);
  return { id: o.id, acct: o.stripeAccountId! };
}
const mkGift = async (orgId: string, campaignId: string | null = null) =>
  (await withTenant(orgId, (tx) => tx.insert(gifts).values({ organizationId: orgId, campaignId, amountCents: 10000, chargeCents: 10433, coverFees: true, feePlatformCents: 100, feeProcessingCents: 333, source: "online" }).returning()))[0];
const paid = (o: { id: string; acct: string }, giftId: string, eventId = `${tag}_e${++evt}`) => ({
  kind: "paid", eventId, accountId: o.acct, giftId, orgId: o.id, sessionId: `cs_${giftId}`, paymentIntentId: `pi_${giftId}`,
  amountTotalCents: 10433, customer: { email: "w@x.org", name: "W" },
}) as ProviderEvent;

beforeEach(() => { refreshed.length = 0; triggered.mockClear(); });
afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("webhook wiring", () => {
  it("a paid event audits the status change (actor: the system, with the Stripe event id), queues ONE receipt job, refreshes the campaign page and starts the worker", async () => {
    const o = await mkOrg();
    const camp = await publishCampaign(o.id, (await createCampaign(o.id, { title: "Wells", story: "s", suggestedAmountsCents: [1000] })).id);
    const g = await mkGift(o.id, camp.id);
    const e = paid(o, g.id);
    expect(await processProviderEvent(e)).toBe("processed");

    const a = (await listAudit(o.id, { entityId: g.id })).entries;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: "gift.status_changed", actorEmail: null, before: { status: "pending" }, after: { status: "succeeded", stripeEventId: e.eventId } });

    const queued = await db.select().from(jobs).where(eq(jobs.organizationId, o.id));
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ type: "issue_receipt", payload: { giftId: g.id }, status: "pending", dedupeKey: `issue_receipt:${g.id}` });
    expect(refreshed).toEqual([[camp.slug]]);
    expect(triggered).toHaveBeenCalledTimes(1);
  });

  it("the same event twice (and a second event for an already succeeded gift) adds no second audit entry, job, refresh or trigger", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const e = paid(o, g.id);
    await processProviderEvent(e);
    await processProviderEvent(e); // duplicate event id
    await processProviderEvent(paid(o, g.id)); // a different event about a gift that is already succeeded
    expect((await listAudit(o.id, { entityId: g.id })).total).toBe(1);
    expect(await db.select().from(jobs).where(eq(jobs.organizationId, o.id))).toHaveLength(1);
    expect(triggered).toHaveBeenCalledTimes(1);
  });

  it("20 copies of one event at once: one audit entry and one job", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    const e = paid(o, g.id);
    await Promise.all(Array.from({ length: 20 }, () => processProviderEvent(e)));
    expect((await listAudit(o.id, { entityId: g.id })).total).toBe(1);
    expect(await db.select().from(jobs).where(eq(jobs.organizationId, o.id))).toHaveLength(1);
  });

  it("failed, expired and refunded changes are audited, and a refund refreshes the page", async () => {
    const o = await mkOrg();
    const camp = await publishCampaign(o.id, (await createCampaign(o.id, { title: "Roads", story: "s", suggestedAmountsCents: [1000] })).id);
    const failed = await mkGift(o.id); const expired = await mkGift(o.id); const refunded = await mkGift(o.id, camp.id);
    await processProviderEvent({ kind: "failed", eventId: `${tag}_f`, accountId: o.acct, giftId: failed.id, orgId: o.id, paymentIntentId: "pi_f" });
    await processProviderEvent({ kind: "expired", eventId: `${tag}_x`, accountId: o.acct, giftId: expired.id, orgId: o.id, sessionId: "cs_x" });
    await processProviderEvent(paid(o, refunded.id));
    refreshed.length = 0;
    await processProviderEvent({ kind: "refunded", eventId: `${tag}_r`, accountId: o.acct, paymentIntentId: `pi_${refunded.id}`, fullyRefunded: true });
    expect((await listAudit(o.id, { entityId: failed.id })).entries[0].after).toMatchObject({ status: "failed" });
    expect((await listAudit(o.id, { entityId: expired.id })).entries[0].after).toMatchObject({ status: "expired" });
    expect((await listAudit(o.id, { entityId: refunded.id })).entries.map((x) => (x.after as { status: string }).status)).toEqual(["refunded", "succeeded"]);
    expect(refreshed).toEqual([[camp.slug]]);
  });

  it("noted events (amount mismatch, unknown gift) write no audit entry and queue nothing", async () => {
    const o = await mkOrg();
    const g = await mkGift(o.id);
    await processProviderEvent({ ...paid(o, g.id), amountTotalCents: 1 } as ProviderEvent);
    await processProviderEvent(paid(o, "00000000-0000-4000-8000-000000000000"));
    expect((await listAudit(o.id)).total).toBe(0);
    expect(await db.select().from(jobs).where(eq(jobs.organizationId, o.id))).toEqual([]);
    expect(triggered).not.toHaveBeenCalled();
  });

  it("a failing page refresh or job trigger never fails the webhook", async () => {
    const o = await mkOrg();
    const camp = await publishCampaign(o.id, (await createCampaign(o.id, { title: "Schools", story: "s", suggestedAmountsCents: [1000] })).id);
    const g = await mkGift(o.id, camp.id);
    triggered.mockImplementationOnce(() => { throw new Error("worker down"); });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await processProviderEvent(paid(o, g.id))).toBe("processed");
    spy.mockRestore();
    expect((await withTenant(o.id, (tx) => tx.select().from(gifts).where(eq(gifts.id, g.id))))[0].status).toBe("succeeded");
  });
});

describe("campaign audit (FR-068: publish and unpublish)", () => {
  it("publish and archive are audited with the user who did it", async () => {
    const o = await mkOrg();
    const [u] = await db.insert(users).values({ organizationId: o.id, email: `${tag}-admin@x.org`, passwordHash: "x", role: "admin" }).returning();
    const c = await createCampaign(o.id, { title: "Audit Me", story: "s", suggestedAmountsCents: [1000] });
    await publishCampaign(o.id, c.id, u.id);
    await archiveCampaign(o.id, c.id, u.id);
    const a = (await listAudit(o.id, { entityType: "campaign", entityId: c.id })).entries;
    expect(a.map((x) => x.action)).toEqual(["campaign.archived", "campaign.published"]);
    expect(a[0]).toMatchObject({ actorEmail: u.email, before: { status: "published" }, after: { status: "archived" } });
    expect(a[1]).toMatchObject({ actorEmail: u.email, before: { status: "draft" }, after: { status: "published" } });
  });

  it("a campaign that is not ready to publish leaves no audit entry", async () => {
    const o = await mkOrg();
    const c = await createCampaign(o.id, { title: "Empty" });
    await expect(publishCampaign(o.id, c.id)).rejects.toMatchObject({ code: "invalid" });
    expect((await listAudit(o.id)).total).toBe(0);
  });
});
