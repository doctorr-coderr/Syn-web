import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { auditLog, donors, gifts, organizations } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { createCampaign, getCampaignProgress, publishCampaign } from "../../src/server/campaigns/campaigns";
import { createDonor, getDonorHistory } from "../../src/server/crm/donors";
import { AppError } from "../../src/server/http/errors";
import { editOfflineGift, recordOfflineGift, voidOfflineGift } from "../../src/server/gifts/offline";
import { getGift, listGifts } from "../../src/server/gifts/queries";
import { listAudit } from "../../src/server/audit/queries";
import { can } from "../../src/server/permissions";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";

const tag = `off${Date.now()}`;
const orgIds: string[] = [];
let n = 0;
const TODAY = new Date("2026-12-26T10:00:00Z");
const actor = { userId: null as unknown as string }; // no real user row needed: audit stores null when absent

async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}` }).returning();
  orgIds.push(o.id);
  return o.id;
}
async function mkCampaign(orgId: string, title = "Clean Water") {
  const c = await createCampaign(orgId, { title, story: "A story.", suggestedAmountsCents: [1000], goalCents: 100000 });
  return publishCampaign(orgId, c.id);
}
const cash = (donorId: string, over: Record<string, unknown> = {}) =>
  ({ donorId, amountCents: 5000, receivedOn: "2026-12-20", method: "cash", ...over });
const record = (orgId: string, input: unknown) => recordOfflineGift(orgId, actor, input, TODAY);
const code = async (p: Promise<unknown>) => { try { await p; return "no error"; } catch (e) { return e instanceof AppError ? e.code : (e as Error).name; } };
const auditFor = async (orgId: string, giftId: string) => (await listAudit(orgId, { entityType: "gift", entityId: giftId })).entries;

afterAll(async () => { await purgeOrganisations(orgIds); await closeOwnerPool(); await pool.end(); });

describe("OG-01: recording a cash gift", () => {
  it("makes a succeeded offline gift with no fee and no charge, linked to the donor and campaign, and audited", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "Dina Donor", email: "dina@x.org" });
    const camp = await mkCampaign(o);
    const { gift, donorCreated, slugs } = await record(o, cash(d.id, { campaignId: camp.id, note: "cheque 1042" }));
    expect(donorCreated).toBe(false);
    expect(slugs).toEqual([camp.slug]);
    expect(gift).toMatchObject({
      source: "offline", status: "succeeded", amountCents: 5000, method: "cash", receivedOn: "2026-12-20", note: "cheque 1042",
      chargeCents: null, coverFees: false, feePlatformCents: 0, feeProcessingCents: 0, donorId: d.id, campaignId: camp.id,
    });
    const hist = await getDonorHistory(o, d.id);
    expect(hist.gifts).toHaveLength(1);
    expect(hist.gifts[0]).toMatchObject({ source: "offline", amountCents: 5000, campaignTitle: "Clean Water" });
    expect(hist.totalCents).toBe(5000);
    expect((await getCampaignProgress(camp.id)).raisedCents).toBe(5000);
    const a = await auditFor(o, gift.id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: "gift.offline_recorded", before: null, after: { amountCents: 5000, method: "cash", status: "succeeded" } });
  });

  it("appears in the gift list marked offline, and the online/offline filter works", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D", email: "d@x.org" });
    const { gift } = await record(o, cash(d.id));
    await withTenant(o, (tx) => tx.insert(gifts).values({ organizationId: o, amountCents: 700, source: "online", status: "succeeded", paidAt: new Date(), chargeCents: 700 }));
    await withTenant(o, (tx) => tx.insert(gifts).values({ organizationId: o, amountCents: 999, source: "online", status: "pending", chargeCents: 999 }));
    const all = await listGifts(o);
    expect(all.total).toBe(2); // the pending attempt is hidden by default
    expect((await listGifts(o, { source: "offline" })).gifts.map((g) => g.id)).toEqual([gift.id]);
    expect((await listGifts(o, { source: "online" })).total).toBe(1);
    expect((await listGifts(o, { status: "pending" })).total).toBe(1);
    expect((await getGift(o, gift.id)).donorName).toBe("D");
  });

  it("the gift date is a real Date for the day it counts: the day received (offline) or the paid time (online), and date filters use it", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D" });
    const { gift } = await record(o, cash(d.id, { receivedOn: "2026-12-20" }));
    const g = await getGift(o, gift.id);
    expect(g.date).toBeInstanceOf(Date);
    expect(g.date.toISOString()).toBe("2026-12-20T00:00:00.000Z");
    const listed = (await listGifts(o)).gifts[0];
    expect(listed.date).toBeInstanceOf(Date);
    await record(o, cash(d.id, { receivedOn: "2026-12-10" }));
    expect((await listGifts(o, { from: "2026-12-15" })).total).toBe(1);
    expect((await listGifts(o, { to: "2026-12-10" })).total).toBe(1); // the whole last day counts
    expect((await listGifts(o, { from: "2026-12-10", to: "2026-12-20" })).total).toBe(2);
    expect((await listGifts(o)).gifts.map((x) => x.date.toISOString().slice(0, 10))).toEqual(["2026-12-20", "2026-12-10"]); // newest first
  });
});

describe("OG-02: a gift that is not valid is refused", () => {
  it("rejects missing, zero, negative, fractional and huge amounts, bad dates and methods, and no donor", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D" });
    const bad: Record<string, unknown>[] = [
      { amountCents: undefined }, { amountCents: 0 }, { amountCents: -500 }, { amountCents: 99 }, { amountCents: 12.5 }, { amountCents: 100_000_001 },
      { receivedOn: undefined }, { receivedOn: "2026-12-28" }, { receivedOn: "2027-01-01" }, { receivedOn: "2026-02-30" }, { receivedOn: "26/12/2026" }, { receivedOn: "1999-12-31" },
      { method: "bitcoin" }, { method: undefined }, { note: "x".repeat(501) },
    ];
    for (const over of bad) {
      await expect(record(o, cash(d.id, over)), JSON.stringify(over)).rejects.toMatchObject({ name: "ZodError" });
    }
    await expect(record(o, { amountCents: 5000, receivedOn: "2026-12-20", method: "cash" })).rejects.toMatchObject({ name: "ZodError" }); // no donor at all
    await expect(record(o, cash(d.id, { newDonor: { name: "X" } }))).rejects.toMatchObject({ name: "ZodError" }); // both donor kinds
    expect((await listGifts(o)).total).toBe(0);
    expect((await listAudit(o)).total).toBe(0); // refused gifts leave no audit entry
  });

  it("allows today, yesterday and (for time zones ahead of the server) tomorrow, and the $1 and $1,000,000 limits", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D" });
    for (const [receivedOn, amountCents] of [["2026-12-26", 100], ["2026-12-25", 100_000_000], ["2026-12-27", 5000]] as const) {
      await record(o, cash(d.id, { receivedOn, amountCents }));
    }
    expect((await listGifts(o)).total).toBe(3);
  });
});

describe("OG-03: a new donor", () => {
  it("creates the donor and links the gift; the same email again reuses that donor", async () => {
    const o = await mkOrg();
    const first = await record(o, { newDonor: { name: "Zed Zelle", email: "Zed@Example.org" }, amountCents: 2500, receivedOn: "2026-12-21", method: "zelle" });
    expect(first.donorCreated).toBe(true);
    const second = await record(o, { newDonor: { name: "Different Name", email: "zed@example.org" }, amountCents: 1000, receivedOn: "2026-12-22", method: "zelle" });
    expect(second.donorCreated).toBe(false);
    expect(second.gift.donorId).toBe(first.gift.donorId);
    const all = await withTenant(o, (tx) => tx.select().from(donors).where(eq(donors.organizationId, o)));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ name: "Zed Zelle", email: "zed@example.org" }); // the existing donor is not rewritten
    expect((await getDonorHistory(o, all[0].id)).totalCents).toBe(3500);
  });

  it("a new donor without an email is allowed", async () => {
    const o = await mkOrg();
    const r = await record(o, { newDonor: { name: "Walk-in Donor" }, amountCents: 2000, receivedOn: "2026-12-21", method: "cash" });
    expect(r.donorCreated).toBe(true);
    const r2 = await record(o, { newDonor: { name: "Another Walk-in" }, amountCents: 2000, receivedOn: "2026-12-21", method: "cash" });
    expect(r2.gift.donorId).not.toBe(r.gift.donorId);
  });
});

describe("OG-05: voiding", () => {
  it("needs a reason, keeps the row, leaves every total, and audits the original values and the reason", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D", email: "d@x.org" });
    const camp = await mkCampaign(o);
    const { gift } = await record(o, cash(d.id, { campaignId: camp.id }));
    await expect(voidOfflineGift(o, actor, gift.id, "")).rejects.toMatchObject({ name: "ZodError" });
    await expect(voidOfflineGift(o, actor, gift.id, "no")).rejects.toMatchObject({ name: "ZodError" });
    expect((await getGift(o, gift.id)).status).toBe("succeeded");

    const { gift: voided, slugs } = await voidOfflineGift(o, actor, gift.id, "Cheque bounced");
    expect(slugs).toEqual([camp.slug]);
    expect(voided).toMatchObject({ status: "voided", voidReason: "Cheque bounced" });
    expect(voided.voidedAt).not.toBeNull();
    expect((await getCampaignProgress(camp.id)).raisedCents).toBe(0);
    const hist = await getDonorHistory(o, d.id);
    expect(hist.totalCents).toBe(0);
    expect(hist.gifts).toHaveLength(1); // the record stays, marked voided
    expect(hist.gifts[0].status).toBe("voided");
    const [row] = await withTenant(o, (tx) => tx.select().from(gifts).where(eq(gifts.id, gift.id)));
    expect(row.amountCents).toBe(5000); // original value untouched

    const a = await auditFor(o, gift.id);
    expect(a.map((x) => x.action)).toEqual(["gift.voided", "gift.offline_recorded"]);
    expect(a[0]).toMatchObject({ reason: "Cheque bounced", before: { status: "succeeded", amountCents: 5000 }, after: { status: "voided" } });
  });

  it("voiding twice is refused and writes no second entry; a voided gift cannot be edited", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D" });
    const { gift } = await record(o, cash(d.id));
    await voidOfflineGift(o, actor, gift.id, "Entered twice");
    expect(await code(voidOfflineGift(o, actor, gift.id, "Again"))).toBe("conflict");
    expect(await code(editOfflineGift(o, actor, gift.id, { amountCents: 100 }, "fix", TODAY))).toBe("conflict");
    expect((await auditFor(o, gift.id)).filter((x) => x.action === "gift.voided")).toHaveLength(1);
  });

  it("20 simultaneous voids make exactly one void and one audit entry", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D" });
    const { gift } = await record(o, cash(d.id));
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => voidOfflineGift(o, actor, gift.id, "Race")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(19);
    expect((await auditFor(o, gift.id)).filter((x) => x.action === "gift.voided")).toHaveLength(1);
  });

  it("an online gift cannot be voided or edited here (it is refunded instead)", async () => {
    const o = await mkOrg();
    const [g] = await withTenant(o, (tx) => tx.insert(gifts).values({ organizationId: o, amountCents: 5000, source: "online", status: "succeeded", chargeCents: 5000 }).returning());
    expect(await code(voidOfflineGift(o, actor, g.id, "Not allowed"))).toBe("invalid");
    expect(await code(editOfflineGift(o, actor, g.id, { amountCents: 100 }, "Not allowed", TODAY))).toBe("invalid");
    expect((await getGift(o, g.id)).status).toBe("succeeded");
  });
});

describe("editing", () => {
  it("changes only what was sent, needs a reason, and audits before and after", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D" });
    const camp = await mkCampaign(o);
    const { gift } = await record(o, cash(d.id, { campaignId: camp.id }));
    await expect(editOfflineGift(o, actor, gift.id, { amountCents: 7500 }, "", TODAY)).rejects.toMatchObject({ name: "ZodError" });
    const { gift: after, slugs } = await editOfflineGift(o, actor, gift.id, { amountCents: 7500, method: "cheque", note: "cheque 7" }, "Typed the wrong amount", TODAY);
    expect(after).toMatchObject({ amountCents: 7500, method: "cheque", note: "cheque 7", receivedOn: "2026-12-20", campaignId: camp.id, feePlatformCents: 0, chargeCents: null });
    expect(slugs).toEqual([camp.slug]);
    expect((await getCampaignProgress(camp.id)).raisedCents).toBe(7500);
    const a = (await auditFor(o, gift.id)).find((x) => x.action === "gift.offline_edited")!;
    expect(a.reason).toBe("Typed the wrong amount");
    expect(a.before).toMatchObject({ amountCents: 5000, method: "cash", note: null });
    expect(a.after).toMatchObject({ amountCents: 7500, method: "cheque", note: "cheque 7" });
  });

  it("moving a gift to another campaign updates both campaigns and refreshes both pages", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D" });
    const c1 = await mkCampaign(o, "First"); const c2 = await mkCampaign(o, "Second");
    const { gift } = await record(o, cash(d.id, { campaignId: c1.id }));
    const { slugs } = await editOfflineGift(o, actor, gift.id, { campaignId: c2.id }, "Wrong campaign", TODAY);
    expect(slugs.sort()).toEqual([c1.slug, c2.slug].sort());
    expect((await getCampaignProgress(c1.id)).raisedCents).toBe(0);
    expect((await getCampaignProgress(c2.id)).raisedCents).toBe(5000);
    const cleared = await editOfflineGift(o, actor, gift.id, { campaignId: null }, "No campaign", TODAY);
    expect(cleared.gift.campaignId).toBeNull();
  });

  it("an edit that changes nothing, or breaks a rule, is refused and leaves no audit entry", async () => {
    const o = await mkOrg();
    const d = await createDonor(o, { name: "D" });
    const { gift } = await record(o, cash(d.id));
    expect(await code(editOfflineGift(o, actor, gift.id, { amountCents: 5000 }, "same", TODAY))).toBe("invalid");
    await expect(editOfflineGift(o, actor, gift.id, { amountCents: 0 }, "zero", TODAY)).rejects.toMatchObject({ name: "ZodError" });
    await expect(editOfflineGift(o, actor, gift.id, { receivedOn: "2027-06-01" }, "future", TODAY)).rejects.toMatchObject({ name: "ZodError" });
    expect(await auditFor(o, gift.id)).toHaveLength(1); // only the "recorded" entry
    expect((await getGift(o, gift.id)).amountCents).toBe(5000);
  });
});

describe("OG-06: permissions and organisation isolation", () => {
  it("viewer cannot record; fundraiser records but cannot edit or void; finance and admin can do everything", () => {
    expect([can("viewer", "gift.view"), can("viewer", "gift.record_offline"), can("viewer", "gift.edit_offline")]).toEqual([true, false, false]);
    expect([can("fundraiser", "gift.record_offline"), can("fundraiser", "gift.edit_offline")]).toEqual([true, false]);
    expect([can("finance", "gift.record_offline"), can("finance", "gift.edit_offline")]).toEqual([true, true]);
    expect([can("admin", "gift.record_offline"), can("admin", "gift.edit_offline")]).toEqual([true, true]);
  });

  it("organisation A cannot see, edit or void B's gift, and cannot attach B's donor or campaign to its own gift", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const da = await createDonor(a, { name: "A donor" });
    const db_ = await createDonor(b, { name: "B donor" });
    const cb = await mkCampaign(b);
    const { gift: gb } = await record(b, cash(db_.id, { campaignId: cb.id }));

    expect((await listGifts(a)).total).toBe(0);
    expect(await code(getGift(a, gb.id))).toBe("not_found");
    expect(await code(editOfflineGift(a, actor, gb.id, { amountCents: 100 }, "steal", TODAY))).toBe("not_found");
    expect(await code(voidOfflineGift(a, actor, gb.id, "steal"))).toBe("not_found");
    expect(await code(record(a, cash(db_.id)))).toBe("invalid"); // B's donor
    expect(await code(record(a, cash(da.id, { campaignId: cb.id })))).toBe("invalid"); // B's published campaign
    const { gift: ga } = await record(a, cash(da.id));
    expect(await code(editOfflineGift(a, actor, ga.id, { donorId: db_.id }, "swap donor", TODAY))).toBe("invalid");
    expect(await code(editOfflineGift(a, actor, ga.id, { campaignId: cb.id }, "swap campaign", TODAY))).toBe("invalid");
    expect((await getGift(b, gb.id)).status).toBe("succeeded"); // untouched
    expect((await listAudit(a)).total).toBe(1); // A's only entry is its own record
  });
});

describe("the audit trail", () => {
  it("is per organisation, newest first, filtered by entity, with the actor's email", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const da = await createDonor(a, { name: "D" });
    const { gift } = await record(a, cash(da.id));
    await voidOfflineGift(a, actor, gift.id, "Entered twice");
    const mine = await listAudit(a);
    expect(mine.total).toBe(2);
    expect(mine.entries[0].action).toBe("gift.voided");
    expect(mine.entries[0].actorEmail).toBeNull(); // no user in this test = "the system"
    expect((await listAudit(b)).total).toBe(0);
    expect((await listAudit(a, { action: "gift.voided" })).total).toBe(1);
    expect((await listAudit(a, { entityId: "00000000-0000-4000-8000-000000000000" })).total).toBe(0);
    const [row] = await db.select().from(auditLog).where(eq(auditLog.entityId, gift.id)).limit(1).catch(() => [undefined]);
    expect(row).toBeUndefined(); // without a tenant the app role sees nothing
  });
});
