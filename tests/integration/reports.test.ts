import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { pool } from "../../src/server/db/client";
import { donors, gifts } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { archiveCampaign, createCampaign, getCampaignProgress, publishCampaign } from "../../src/server/campaigns/campaigns";
import { getDonorHistory } from "../../src/server/crm/donors";
import { assertCan, can } from "../../src/server/permissions";
import { UnauthorizedError } from "../../src/server/http/errors";
import { addDays, addMonths, bucketsBetween, isIsoDate, lapsedCutoff, rangeBounds } from "../../src/server/reports/dates";
import { permissionsFor } from "../../src/server/reports/route-handler";
import {
  campaignsReport, donorsReport, getDashboard, giftsReport,
} from "../../src/server/reports/queries";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";
import { errorCode, makeFixtures, makeTag } from "../helpers/receipt-fixtures";

const tag = makeTag("rp");
const fx = makeFixtures(tag);
/** A fixed "now", so no test depends on the real date. */
const NOW = new Date("2026-12-27T12:00:00Z");

afterAll(async () => {
  await purgeOrganisations(fx.orgIds);
  await closeOwnerPool();
  await pool.end();
});

async function mkCampaign(orgId: string, title: string, goalCents = 0, publish = true) {
  const c = await createCampaign(orgId, { title: `${title} ${tag}`, story: "s", goalCents, suggestedAmountsCents: [2500] });
  if (publish) await publishCampaign(orgId, c.id);
  return c;
}
const setCreated = (orgId: string, donorId: string, iso: string) =>
  withTenant(orgId, (tx) => tx.update(donors).set({ createdAt: new Date(iso) }).where(eq(donors.id, donorId)));

describe("RP-01: one definition of 'raised'", () => {
  it("the dashboard, the campaign bar, the donor totals and the reports all give the sum of SUCCEEDED gifts only", async () => {
    const org = await fx.mkOrg();
    const c = await mkCampaign(org.id, "Main", 100000);
    const d1 = await fx.mkDonor(org.id, { name: "Ada" });
    const d2 = await fx.mkDonor(org.id, { name: "Bo" });
    const mine = { campaignId: c.id };

    // counted: online (no cover), online (cover fees), offline, imported = 10000 + 10000 + 5000 + 2500
    await fx.mkOnlineGift(org.id, { ...mine, donorId: d1.id, amountCents: 10000, chargeCents: 10000, feePlatformCents: 100, feeProcessingCents: 320, paidAt: new Date("2026-12-20T10:00:00Z") });
    await fx.mkOnlineGift(org.id, { ...mine, donorId: d2.id, amountCents: 10000, coverFees: true, chargeCents: 10433, feePlatformCents: 100, feeProcessingCents: 333, paidAt: new Date("2026-12-21T10:00:00Z") });
    await fx.mkGift(org.id, { ...mine, donorId: d1.id, amountCents: 5000, receivedOn: "2026-12-22" });
    await fx.mkGift(org.id, { ...mine, donorId: d2.id, amountCents: 2500, source: "imported", method: "other", receivedOn: "2026-12-23" });
    // not counted: voided, refunded, pending, failed (the online ones carry fees, which must not be counted either)
    await fx.mkGift(org.id, { ...mine, donorId: d1.id, amountCents: 7777, status: "voided", voidedAt: new Date(), voidReason: "mistake", receivedOn: "2026-12-22" });
    await fx.mkOnlineGift(org.id, { ...mine, donorId: d1.id, amountCents: 8888, status: "refunded", chargeCents: 8888, feePlatformCents: 99, feeProcessingCents: 99 });
    await fx.mkOnlineGift(org.id, { ...mine, donorId: d2.id, amountCents: 6666, status: "pending", paidAt: null, chargeCents: 6666, feePlatformCents: 77 });
    await fx.mkOnlineGift(org.id, { ...mine, donorId: d2.id, amountCents: 5555, status: "failed", paidAt: null, chargeCents: 5555, feePlatformCents: 55 });

    const dash = await getDashboard(org.id, "all", NOW);
    expect(dash.hasGifts).toBe(true);
    expect(dash.totalCents).toBe(27500);
    expect(dash.giftCount).toBe(4);
    expect(dash.averageCents).toBe(6875);
    expect(dash.donorCount).toBe(2);

    // the same number everywhere else
    expect((await getCampaignProgress(c.id)).raisedCents).toBe(27500);
    const donorsRep = await donorsReport(org.id);
    expect(donorsRep.rows.reduce((n, r) => n + r.totalCents, 0)).toBe(27500);
    expect((await getDonorHistory(org.id, d1.id)).totalCents).toBe(15000);
    expect((await getDonorHistory(org.id, d2.id)).totalCents).toBe(12500);
    expect(donorsRep.rows.find((r) => r.id === d1.id)!.totalCents).toBe(15000);
    expect(donorsRep.rows.find((r) => r.id === d2.id)!.totalCents).toBe(12500);
    expect((await giftsReport(org.id)).totals.amountCents).toBe(27500);
    expect((await giftsReport(org.id)).total).toBe(4);
    const camp = (await campaignsReport(org.id)).rows.find((r) => r.id === c.id)!;
    expect(camp).toMatchObject({ raisedCents: 27500, giftCount: 4, goalCents: 100000, percent: 28, status: "published" });

    // by source, and fees on ONLINE succeeded gifts only
    expect(dash.bySource).toEqual([
      { source: "online", raisedCents: 20000, giftCount: 2 },
      { source: "offline", raisedCents: 5000, giftCount: 1 },
      { source: "imported", raisedCents: 2500, giftCount: 1 },
    ]);
    expect(dash.fees).toEqual({ platformCents: 200, processingCents: 653, totalCents: 853 });
    // what the organisation keeps: 9580 + 10000 + 5000 + 2500
    expect(dash.netCents).toBe(27080);
  });

  it("a gift voided or refunded afterwards leaves every total at once", async () => {
    const org = await fx.mkOrg();
    const c = await mkCampaign(org.id, "Shrinking");
    const donor = await fx.mkDonor(org.id);
    const keep = await fx.mkGift(org.id, { campaignId: c.id, donorId: donor.id, amountCents: 4000 });
    const gone = await fx.mkGift(org.id, { campaignId: c.id, donorId: donor.id, amountCents: 1000 });
    expect((await getDashboard(org.id, "all", NOW)).totalCents).toBe(5000);
    await withTenant(org.id, (tx) =>
      tx.update(gifts).set({ status: "voided", voidedAt: new Date(), voidReason: "test" }).where(eq(gifts.id, gone.id)),
    );
    expect((await getDashboard(org.id, "all", NOW)).totalCents).toBe(4000);
    expect((await getCampaignProgress(c.id)).raisedCents).toBe(4000);
    expect((await donorsReport(org.id)).rows[0].totalCents).toBe(4000);
    expect((await giftsReport(org.id)).rows.map((r) => r.id)).toEqual([keep.id]);
  });
});

describe("RP-02: ranges are whole calendar days", () => {
  it("includes the whole first and last day, excludes the day before and the day after", async () => {
    const org = await fx.mkOrg();
    // NOW is 2026-12-27, so 30d is 2026-11-28 .. 2026-12-27
    await fx.mkOnlineGift(org.id, { amountCents: 1000, chargeCents: 1000, paidAt: new Date("2026-11-27T23:59:59Z") }); // day before: out
    await fx.mkOnlineGift(org.id, { amountCents: 2000, chargeCents: 2000, paidAt: new Date("2026-11-28T00:00:00Z") }); // first day: in
    await fx.mkOnlineGift(org.id, { amountCents: 4000, chargeCents: 4000, paidAt: new Date("2026-12-27T23:59:00Z") }); // 23:59 UTC on the last day: in, on its own day
    await fx.mkOnlineGift(org.id, { amountCents: 8000, chargeCents: 8000, paidAt: new Date("2026-12-28T00:00:00Z") }); // day after: out
    await fx.mkGift(org.id, { amountCents: 100, receivedOn: "2026-11-27" }); // offline: out
    await fx.mkGift(org.id, { amountCents: 200, receivedOn: "2026-11-28" }); // offline: in
    await fx.mkGift(org.id, { amountCents: 400, source: "imported", method: "other", receivedOn: "2026-12-27" }); // imported: in

    const d = await getDashboard(org.id, "30d", NOW);
    expect(d.from).toBe("2026-11-28");
    expect(d.to).toBe("2026-12-27");
    expect(d.totalCents).toBe(2000 + 4000 + 200 + 400);
    expect(d.series).toHaveLength(30);
    expect(d.series[0]).toMatchObject({ date: "2026-11-28", raisedCents: 2200, giftCount: 2 });
    expect(d.series[29]).toMatchObject({ date: "2026-12-27", raisedCents: 4400, giftCount: 2 });
    expect(d.series.reduce((n, p) => n + p.raisedCents, 0)).toBe(d.totalCents);
    expect((await getDashboard(org.id, "all", NOW)).totalCents).toBe(1000 + 2000 + 4000 + 8000 + 100 + 200 + 400); // 'all' has no edge
  });

  it("the gifts report uses the same days: from and to are both inclusive", async () => {
    const org = await fx.mkOrg();
    await fx.mkOnlineGift(org.id, { amountCents: 1000, chargeCents: 1000, paidAt: new Date("2026-03-09T23:59:59Z") });
    await fx.mkOnlineGift(org.id, { amountCents: 2000, chargeCents: 2000, paidAt: new Date("2026-03-10T00:00:00Z") });
    await fx.mkOnlineGift(org.id, { amountCents: 4000, chargeCents: 4000, paidAt: new Date("2026-03-11T23:59:59Z") });
    await fx.mkOnlineGift(org.id, { amountCents: 8000, chargeCents: 8000, paidAt: new Date("2026-03-12T00:00:00Z") });
    const r = await giftsReport(org.id, { from: "2026-03-10", to: "2026-03-11" });
    expect(r.rows.map((x) => [x.date, x.amountCents])).toEqual([["2026-03-11", 4000], ["2026-03-10", 2000]]); // newest first
    expect(r.totals.amountCents).toBe(6000);
  });

  it("90d, year and all mean what they say", async () => {
    const org = await fx.mkOrg();
    await fx.mkGift(org.id, { amountCents: 100, receivedOn: "2026-09-29" }); // first day of 90d: in
    await fx.mkGift(org.id, { amountCents: 200, receivedOn: "2026-09-28" }); // out of 90d
    await fx.mkGift(org.id, { amountCents: 400, receivedOn: "2026-01-01" }); // first day of 'year': in
    await fx.mkGift(org.id, { amountCents: 800, receivedOn: "2025-12-31" }); // out of 'year'
    await fx.mkGift(org.id, { amountCents: 1600, receivedOn: "2024-05-17" });
    const d90 = await getDashboard(org.id, "90d", NOW);
    expect([d90.from, d90.series.length, d90.totalCents]).toEqual(["2026-09-29", 90, 100]);
    const yr = await getDashboard(org.id, "year", NOW);
    expect([yr.from, yr.granularity, yr.series.length, yr.totalCents]).toEqual(["2026-01-01", "month", 12, 100 + 200 + 400]);
    expect(yr.series.map((p) => p.date)[0]).toBe("2026-01-01");
    expect(yr.series.find((p) => p.date === "2026-09-01")!.raisedCents).toBe(300); // monthly buckets: Sep 28 and Sep 29
    const all = await getDashboard(org.id, "all", NOW);
    expect([all.from, all.granularity, all.totalCents]).toEqual(["2024-05-01", "month", 3100]);
    expect(all.series[0]).toMatchObject({ date: "2024-05-01", raisedCents: 1600 });
    expect(all.series.at(-1)!.date).toBe("2026-12-01");
    expect(all.series).toHaveLength(32); // May 2024 .. Dec 2026, month by month, no gaps
  });
});

describe("RP-03: gaps are zeros, and an empty organisation is not an error", () => {
  it("days without gifts are zero in the series", async () => {
    const org = await fx.mkOrg();
    await fx.mkGift(org.id, { amountCents: 1234, receivedOn: "2026-12-10" });
    const d = await getDashboard(org.id, "30d", NOW);
    expect(d.series).toHaveLength(30);
    expect(d.series.filter((p) => p.raisedCents > 0)).toEqual([{ date: "2026-12-10", raisedCents: 1234, giftCount: 1 }]);
    expect(d.series.filter((p) => p.raisedCents === 0 && p.giftCount === 0)).toHaveLength(29);
    // dates are consecutive
    d.series.forEach((p, i) => expect(p.date).toBe(addDays("2026-11-28", i)));
  });

  it("an organisation with no gifts gets zeros and empty lists in every range, never NaN", async () => {
    const org = await fx.mkOrg();
    for (const range of ["30d", "90d", "year", "all"] as const) {
      const d = await getDashboard(org.id, range, NOW);
      expect(d).toMatchObject({
        hasGifts: false, totalCents: 0, giftCount: 0, averageCents: 0, donorCount: 0, newDonorCount: 0, netCents: 0,
        fees: { platformCents: 0, processingCents: 0, totalCents: 0 }, topCampaigns: [], recentGifts: [],
      });
      expect(d.series.every((p) => p.raisedCents === 0 && p.giftCount === 0)).toBe(true);
      expect(d.bySource.map((s) => [s.source, s.raisedCents, s.giftCount])).toEqual([["online", 0, 0], ["offline", 0, 0], ["imported", 0, 0]]);
      expect(JSON.stringify(d)).not.toMatch(/NaN|null.*Infinity/);
    }
    expect((await getDashboard(org.id, "all", NOW)).series).toEqual([]);
    expect(await giftsReport(org.id)).toMatchObject({ rows: [], total: 0, totals: { amountCents: 0, feesCents: 0, netCents: 0 } });
    expect(await donorsReport(org.id)).toMatchObject({ rows: [], total: 0 });
    expect(await campaignsReport(org.id)).toEqual({ rows: [], total: 0 });
  });

  it("an organisation that has gifts, but none in this period, still has hasGifts true", async () => {
    const org = await fx.mkOrg();
    await fx.mkGift(org.id, { amountCents: 500, receivedOn: "2020-01-15" });
    const d = await getDashboard(org.id, "30d", NOW);
    expect(d.hasGifts).toBe(true);
    expect(d.totalCents).toBe(0);
  });

  it("an unknown range is refused; no range means 30 days", async () => {
    const org = await fx.mkOrg();
    await expect(getDashboard(org.id, "week", NOW)).rejects.toMatchObject({ name: "ZodError" });
    expect((await getDashboard(org.id, undefined, NOW)).range).toBe("30d");
  });
});

describe("the dashboard lists", () => {
  it("top 5 campaigns by money, recent gifts newest first (at most 10), new donors counted by the day they were added", async () => {
    const org = await fx.mkOrg();
    const camps = [];
    for (let i = 1; i <= 6; i++) camps.push(await mkCampaign(org.id, `Camp${i}`));
    const d = await fx.mkDonor(org.id, { name: "Cy" });
    const old = await fx.mkDonor(org.id, { name: "Old" });
    await setCreated(org.id, d.id, "2026-12-01T09:00:00Z");
    await setCreated(org.id, old.id, "2026-06-01T09:00:00Z");
    for (let i = 0; i < 6; i++) await fx.mkGift(org.id, { campaignId: camps[i].id, donorId: d.id, amountCents: (i + 1) * 1000, receivedOn: "2026-12-05" });
    await fx.mkGift(org.id, { donorId: d.id, amountCents: 9_999_900, receivedOn: "2026-12-06" }); // no campaign: in totals, not in "top campaigns"
    for (let i = 0; i < 8; i++) await fx.mkGift(org.id, { donorId: d.id, amountCents: 100, receivedOn: addDays("2026-12-10", i) });

    const dash = await getDashboard(org.id, "30d", NOW);
    expect(dash.topCampaigns.map((c) => c.raisedCents)).toEqual([6000, 5000, 4000, 3000, 2000]);
    expect(dash.topCampaigns[0].title).toBe(`Camp6 ${tag}`);
    expect(dash.recentGifts).toHaveLength(10);
    expect(dash.recentGifts.map((g) => g.date)).toEqual([...dash.recentGifts.map((g) => g.date)].sort().reverse());
    expect(dash.recentGifts[0]).toMatchObject({ date: "2026-12-17", amountCents: 100, donorName: "Cy" });
    expect(dash.newDonorCount).toBe(1); // 30d: only Cy
    expect((await getDashboard(org.id, "year", NOW)).newDonorCount).toBe(2);
    expect((await getDashboard(org.id, "all", NOW)).newDonorCount).toBe(2);
    expect(dash.donorCount).toBe(1);
    expect(dash.totalCents).toBe(21000 + 9_999_900 + 800);
  });

  it("a gift with no donor counts as one donor, like the campaign page does", async () => {
    const org = await fx.mkOrg();
    const donor = await fx.mkDonor(org.id);
    await fx.mkGift(org.id, { donorId: donor.id, amountCents: 100 });
    await fx.mkGift(org.id, { donorId: donor.id, amountCents: 100 });
    await fx.mkGift(org.id, { amountCents: 100, donorId: null });
    await fx.mkGift(org.id, { amountCents: 100, donorId: null });
    expect((await getDashboard(org.id, "all", NOW)).donorCount).toBe(3);
  });
});

describe("RP-04: another organisation's rows never appear", () => {
  it("A's dashboard and reports ignore B, even when a B gift points at A's campaign or donor", async () => {
    const a = await fx.mkOrg();
    const b = await fx.mkOrg();
    const campA = await mkCampaign(a.id, "A camp", 50000);
    const campB = await mkCampaign(b.id, "B camp", 50000);
    const donorA = await fx.mkDonor(a.id, { name: "Donor A" });
    const donorB = await fx.mkDonor(b.id, { name: "Donor B" });
    await fx.mkGift(a.id, { campaignId: campA.id, donorId: donorA.id, amountCents: 1000, receivedOn: "2026-12-01" });
    await fx.mkGift(b.id, { campaignId: campB.id, donorId: donorB.id, amountCents: 99000, receivedOn: "2026-12-01" });
    // a database slip: B's gifts pointing at A's campaign and A's donor (the foreign keys do not check the organisation)
    await fx.mkGift(b.id, { campaignId: campA.id, donorId: donorA.id, amountCents: 77000, receivedOn: "2026-12-02" });

    const da = await getDashboard(a.id, "all", NOW);
    expect(da.totalCents).toBe(1000);
    expect(da.topCampaigns).toEqual([{ id: campA.id, title: `A camp ${tag}`, raisedCents: 1000, giftCount: 1 }]);
    expect(da.recentGifts.map((g) => g.donorName)).toEqual(["Donor A"]);
    expect((await giftsReport(a.id)).total).toBe(1);
    expect((await donorsReport(a.id)).rows.map((r) => [r.name, r.totalCents])).toEqual([["Donor A", 1000]]);
    expect((await campaignsReport(a.id)).rows.map((r) => [r.title, r.raisedCents])).toEqual([[`A camp ${tag}`, 1000]]);
    // and B sees only its own gifts, with no donor name leaked from A
    const rb = await giftsReport(b.id);
    expect(rb.total).toBe(2);
    expect(rb.rows.find((r) => r.amountCents === 77000)).toMatchObject({ donorName: null, campaignTitle: null });
    expect((await getDashboard(b.id, "all", NOW)).topCampaigns.map((c) => c.title)).toEqual([`B camp ${tag}`]);
  });
});

describe("RP-05: fees add up", () => {
  it("net is what the organisation keeps: with 'cover fees' the net equals the gift amount", async () => {
    const org = await fx.mkOrg();
    await fx.mkOnlineGift(org.id, { amountCents: 10000, coverFees: true, chargeCents: 10433, feePlatformCents: 100, feeProcessingCents: 333, paidAt: new Date("2026-12-01T10:00:00Z") });
    await fx.mkOnlineGift(org.id, { amountCents: 10000, coverFees: false, chargeCents: 10000, feePlatformCents: 100, feeProcessingCents: 320, paidAt: new Date("2026-12-02T10:00:00Z") });
    await fx.mkGift(org.id, { amountCents: 5000, receivedOn: "2026-12-03" }); // offline: no fees
    const r = await giftsReport(org.id);
    const by = (amount: number, source: string) => r.rows.find((x) => x.amountCents === amount && x.source === source)!;
    const covered = r.rows.find((x) => x.feesCents === 433)!;
    expect(covered).toMatchObject({ amountCents: 10000, netCents: 10000 });
    expect(r.rows.find((x) => x.feesCents === 420)).toMatchObject({ amountCents: 10000, netCents: 9580 });
    expect(by(5000, "offline")).toMatchObject({ feesCents: 0, netCents: 5000 });
    expect(r.totals).toEqual({ amountCents: 25000, feesCents: 853, netCents: 24580 });
  });
});

describe("RP-06: who may read and export", () => {
  const roles = ["admin", "finance", "fundraiser", "viewer"] as const;
  const allowed = (role: string, kind: "gifts" | "donors" | "campaigns", csv: boolean) => permissionsFor(kind, csv).every((a) => can(role, a));

  it("every role reads the reports and downloads the gifts and campaigns CSV; only admin and finance get the donor CSV", () => {
    for (const role of roles) {
      for (const kind of ["gifts", "donors", "campaigns"] as const) expect(allowed(role, kind, false)).toBe(true);
      expect(allowed(role, "gifts", true)).toBe(true);
      expect(allowed(role, "campaigns", true)).toBe(true);
    }
    expect(allowed("admin", "donors", true)).toBe(true);
    expect(allowed("finance", "donors", true)).toBe(true);
    expect(allowed("fundraiser", "donors", true)).toBe(false);
    expect(allowed("viewer", "donors", true)).toBe(false);
    expect(permissionsFor("donors", true)).toEqual(["report.view", "donor.export"]);
  });

  it("nobody signed in gets 401, an inactive user too, and a viewer gets 403 on the donor export", () => {
    expect(() => assertCan(null, "report.view")).toThrow(UnauthorizedError);
    expect(() => assertCan({ role: "admin", status: "deactivated" }, "report.view")).toThrow(UnauthorizedError);
    expect(() => assertCan({ role: "viewer", status: "active" }, "donor.export")).toThrowError(/permission/);
  });
});

describe("the gifts report", () => {
  it("filters by campaign, source and donor, and pages 50 at a time with totals over everything", async () => {
    const org = await fx.mkOrg();
    const c = await mkCampaign(org.id, "Paged");
    const d = await fx.mkDonor(org.id, { name: "Dee" });
    for (let i = 0; i < 120; i++) await fx.mkGift(org.id, { campaignId: i < 100 ? c.id : null, donorId: i % 2 ? d.id : null, amountCents: 100, receivedOn: addDays("2026-01-01", i) });
    const p1 = await giftsReport(org.id);
    expect([p1.rows.length, p1.total, p1.page, p1.pageSize, p1.totals.amountCents]).toEqual([50, 120, 1, 50, 12000]);
    expect((await giftsReport(org.id, { page: 3 })).rows).toHaveLength(20);
    expect((await giftsReport(org.id, { page: 4 })).rows).toHaveLength(0);
    expect(p1.rows[0].date >= p1.rows[49].date).toBe(true);
    expect((await giftsReport(org.id, { campaignId: c.id })).total).toBe(100);
    expect((await giftsReport(org.id, { donorId: d.id })).total).toBe(60);
    expect((await giftsReport(org.id, { source: "online" })).total).toBe(0);
    expect((await giftsReport(org.id, { source: "offline", campaignId: c.id, donorId: d.id })).total).toBe(50);
  });

  it("bad filters are refused with a clear message; empty form fields are ignored", async () => {
    const org = await fx.mkOrg();
    await fx.mkGift(org.id, { amountCents: 100 });
    await expect(giftsReport(org.id, { from: "13/45/2026" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(giftsReport(org.id, { to: "2026-02-30" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(giftsReport(org.id, { campaignId: "nope" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(giftsReport(org.id, { source: "carrier-pigeon" })).rejects.toMatchObject({ name: "ZodError" });
    expect(await errorCode(giftsReport(org.id, { from: "2026-05-02", to: "2026-05-01" }))).toBe("invalid");
    expect((await giftsReport(org.id, { from: "", to: "", campaignId: "", source: "", donorId: "" })).total).toBe(1);
  });
});

describe("the donors report", () => {
  it("totals, counts, first and last gift, tags, sorting, search, and the 'lapsed' filter", async () => {
    const org = await fx.mkOrg();
    const mk = async (name: string, email: string | null) => fx.mkDonor(org.id, { name, email });
    const lapsed = await mk("Lapsed Lou", `${tag}-lou@d.test`); // last gift exactly 12 months ago: lapsed
    const recent = await mk("Recent Rae", `${tag}-rae@d.test`); // last gift 12 months minus a day ago: not lapsed
    await mk("Never Ned", null); // never gave
    const voidedOnly = await mk("Voided Vic", `${tag}-vic@d.test`);
    const big = await mk("Big Bea", `${tag}-bea@d.test`);
    await withTenant(org.id, (tx) => tx.update(donors).set({ tags: ["board", "major"] }).where(eq(donors.id, big.id)));
    await fx.mkGift(org.id, { donorId: lapsed.id, amountCents: 1000, receivedOn: "2025-12-27" });
    await fx.mkGift(org.id, { donorId: lapsed.id, amountCents: 500, receivedOn: "2025-03-01" });
    await fx.mkGift(org.id, { donorId: recent.id, amountCents: 700, receivedOn: "2025-12-28" });
    await fx.mkGift(org.id, { donorId: voidedOnly.id, amountCents: 900, status: "voided", voidedAt: new Date(), voidReason: "x", receivedOn: "2024-01-01" });
    await fx.mkGift(org.id, { donorId: big.id, amountCents: 50000, source: "imported", method: "other", receivedOn: "2026-06-30" });
    await fx.mkOnlineGift(org.id, { donorId: big.id, amountCents: 20000, chargeCents: 20000, paidAt: new Date("2026-12-26T08:00:00Z") });

    const all = await donorsReport(org.id, {}, NOW);
    expect(all.total).toBe(5);
    expect(all.rows.map((r) => r.name)).toEqual(["Big Bea", "Lapsed Lou", "Recent Rae", "Never Ned", "Voided Vic"]); // by total, biggest first
    expect(all.rows[0]).toMatchObject({ totalCents: 70000, giftCount: 2, firstGiftDate: "2026-06-30", lastGiftDate: "2026-12-26", tags: ["board", "major"] });
    expect(all.rows.find((r) => r.name === "Lapsed Lou")).toMatchObject({ totalCents: 1500, giftCount: 2, firstGiftDate: "2025-03-01", lastGiftDate: "2025-12-27" });
    expect(all.rows.find((r) => r.name === "Never Ned")).toMatchObject({ totalCents: 0, giftCount: 0, firstGiftDate: null, lastGiftDate: null });
    expect(all.rows.find((r) => r.name === "Voided Vic")).toMatchObject({ totalCents: 0, giftCount: 0 }); // a voided gift is not giving

    expect(lapsedCutoff("2026-12-27")).toBe("2025-12-27");
    expect((await donorsReport(org.id, { lapsed: "1" }, NOW)).rows.map((r) => r.name)).toEqual(["Lapsed Lou"]);
    expect((await donorsReport(org.id, { lapsed: "true" }, NOW)).total).toBe(1);
    expect((await donorsReport(org.id, { lapsed: "0" }, NOW)).total).toBe(5);

    expect((await donorsReport(org.id, { sort: "name" })).rows.map((r) => r.name)).toEqual(["Big Bea", "Lapsed Lou", "Never Ned", "Recent Rae", "Voided Vic"]);
    expect((await donorsReport(org.id, { sort: "gifts" })).rows[0].name).toBe("Big Bea");
    expect((await donorsReport(org.id, { sort: "last", dir: "asc" })).rows.slice(0, 2).map((r) => r.name)).toEqual(["Lapsed Lou", "Recent Rae"]);
    expect((await donorsReport(org.id, { sort: "first", dir: "asc" })).rows[0].name).toBe("Lapsed Lou");
    expect((await donorsReport(org.id, { q: "rae" })).rows.map((r) => r.name)).toEqual(["Recent Rae"]);
    expect((await donorsReport(org.id, { q: `${tag}-bea@` })).rows.map((r) => r.name)).toEqual(["Big Bea"]);
    expect((await donorsReport(org.id, { q: "100%" })).total).toBe(0); // a % in the search is text, not a wildcard
    await expect(donorsReport(org.id, { sort: "drop table" })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("pages 50 at a time with the full total", async () => {
    const org = await fx.mkOrg();
    await withTenant(org.id, (tx) =>
      tx.insert(donors).values(Array.from({ length: 70 }, (_, i) => ({ organizationId: org.id, name: `Donor ${String(i).padStart(2, "0")}` }))),
    );
    const p1 = await donorsReport(org.id, { sort: "name" });
    const p2 = await donorsReport(org.id, { sort: "name", page: 2 });
    expect([p1.rows.length, p1.total, p2.rows.length, p2.total]).toEqual([50, 70, 20, 70]);
    expect(p2.rows[0].name).toBe("Donor 50");
  });
});

describe("the campaigns report", () => {
  it("goal, raised, percent, gift count and status for every campaign, counting succeeded gifts only", async () => {
    const org = await fx.mkOrg();
    const live = await mkCampaign(org.id, "Live", 200000);
    const noGoal = await mkCampaign(org.id, "No goal", 0);
    const draft = await mkCampaign(org.id, "Draft", 5000, false);
    const old = await mkCampaign(org.id, "Old", 10000);
    await fx.mkGift(org.id, { campaignId: live.id, amountCents: 50000 });
    await fx.mkOnlineGift(org.id, { campaignId: live.id, amountCents: 150000, chargeCents: 150000 });
    await fx.mkGift(org.id, { campaignId: live.id, amountCents: 3333, status: "voided", voidedAt: new Date(), voidReason: "x" });
    await fx.mkGift(org.id, { campaignId: noGoal.id, amountCents: 1234 });
    await fx.mkGift(org.id, { campaignId: old.id, amountCents: 15000 }); // over goal: 150%
    await archiveCampaign(org.id, old.id);

    const { rows, total } = await campaignsReport(org.id);
    expect(total).toBe(4);
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by(live.id)).toMatchObject({ goalCents: 200000, raisedCents: 200000, percent: 100, giftCount: 2, status: "published" });
    expect(by(noGoal.id)).toMatchObject({ goalCents: 0, raisedCents: 1234, percent: null, giftCount: 1 });
    expect(by(draft.id)).toMatchObject({ raisedCents: 0, giftCount: 0, percent: 0, status: "draft" });
    expect(by(old.id)).toMatchObject({ raisedCents: 15000, percent: 150, status: "archived" });
    expect(rows.map((r) => r.raisedCents)).toEqual([200000, 15000, 1234, 0]); // biggest first
  });
});

describe("calendar helpers", () => {
  it("move by days and months in UTC without drifting, and know real dates", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonths("2028-02-29", -12)).toBe("2027-02-28");
    expect(addMonths("2026-01-15", -2)).toBe("2025-11-15");
    expect(addMonths("2026-12-01", -11)).toBe("2026-01-01");
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2028-02-29")).toBe(true);
    expect(isIsoDate("2026-2-9")).toBe(false);
    expect(bucketsBetween("2026-01-15", "2026-04-02", "month")).toEqual(["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"]);
    expect(bucketsBetween("2026-12-30", "2027-01-02", "day")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(rangeBounds("all", "2026-12-27", null)).toEqual({ from: null, to: "2026-12-27", granularity: "month" });
  });
});
