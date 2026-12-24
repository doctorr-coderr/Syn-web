import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { campaigns, organizations } from "../../src/server/db/schema";
import { assertCan } from "../../src/server/permissions";
import { AppError } from "../../src/server/http/errors";
import {
  archiveCampaign, createCampaign, getCampaign, getCampaignProgress, getPublishedCampaignBySlug,
  listCampaigns, publishCampaign, slugifyTitle, updateCampaign,
} from "../../src/server/campaigns/campaigns";

const tag = `camp${Date.now()}`;
const orgIds: string[] = [];
let n = 0;

async function mkOrg() {
  const [o] = await db.insert(organizations).values({ name: `Org ${tag}`, slug: `${tag}-${++n}` }).returning();
  orgIds.push(o.id);
  return o.id;
}
const ready = (title: string) => ({ title, story: "A real story.", suggestedAmountsCents: [10000, 2500, 5000], goalCents: 500000 });
const code = async (p: Promise<unknown>) => {
  try { await p; return "no error"; } catch (e) { return e instanceof AppError ? e.code : `other: ${String(e)}`; }
};

afterAll(async () => {
  if (orgIds.length) {
    // each organisation can only delete its own rows
    for (const id of orgIds) {
      const { withTenant } = await import("../../src/server/db/tenant");
      await withTenant(id, (tx) => tx.delete(campaigns).where(eq(campaigns.organizationId, id)));
    }
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
  }
  await pool.end();
});

describe("tenant isolation for campaigns", () => {
  it("A's staff list never shows B's campaigns, INCLUDING B's published ones", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const aDraft = await createCampaign(a, ready("A draft"));
    const bDraft = await createCampaign(b, ready("B draft"));
    const bLive = await createCampaign(b, ready("B live"));
    await publishCampaign(b, bLive.id);

    // The public policy makes B's published row readable from inside A's tenant. Prove it, so this
    // test fails loudly if the policy is ever removed and the explanation above stops being true.
    const { withTenant } = await import("../../src/server/db/tenant");
    const rawInsideA = await withTenant(a, (tx) => tx.select({ id: campaigns.id }).from(campaigns));
    expect(rawInsideA.map((r) => r.id)).toContain(bLive.id);

    // ...but the service filters by organisation, so the staff list is clean.
    const listA = await listCampaigns(a);
    expect(listA.map((c) => c.id)).toEqual([aDraft.id]);
    const listB = await listCampaigns(b);
    expect(listB.map((c) => c.id).sort()).toEqual([bDraft.id, bLive.id].sort());
  });

  it("A cannot read, edit, publish or archive B's campaign, even a published one: always 'not_found'", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const live = await createCampaign(b, ready("B secret live"));
    await publishCampaign(b, live.id);
    const draft = await createCampaign(b, ready("B secret draft"));

    for (const target of [live, draft]) {
      expect(await code(getCampaign(a, target.id))).toBe("not_found");
      expect(await code(updateCampaign(a, target.id, { title: "Hacked" }))).toBe("not_found");
      expect(await code(publishCampaign(a, target.id))).toBe("not_found");
      expect(await code(archiveCampaign(a, target.id))).toBe("not_found");
    }
    expect((await getCampaign(b, live.id)).title).toBe("B secret live");
    expect((await getCampaign(b, live.id)).status).toBe("published");
  });

  it("row-level security itself blocks writing another organisation's row, whatever the code does", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const { withTenant } = await import("../../src/server/db/tenant");
    await expect(
      withTenant(a, (tx) => tx.insert(campaigns).values({ organizationId: b, slug: `${tag}-sneaky`, title: "Sneaky" })),
    ).rejects.toThrow();
    const live = await createCampaign(b, ready("B live two"));
    await publishCampaign(b, live.id);
    const changed = await withTenant(a, (tx) =>
      tx.update(campaigns).set({ title: "Hacked" }).where(eq(campaigns.id, live.id)).returning(),
    );
    expect(changed).toHaveLength(0); // visible through the public policy, but not writable
  });
});

describe("public lookup", () => {
  it("returns only published campaigns; draft, archived and unknown give null", async () => {
    const org = await mkOrg();
    const c = await createCampaign(org, ready("Public lookup"));
    expect(await getPublishedCampaignBySlug(c.slug)).toBeNull(); // draft
    await publishCampaign(org, c.id);
    const pub = await getPublishedCampaignBySlug(c.slug);
    expect(pub).toMatchObject({ id: c.id, title: "Public lookup", suggestedAmountsCents: [2500, 5000, 10000], goalCents: 500000 });
    expect(Object.keys(pub!)).not.toContain("organizationId");
    await archiveCampaign(org, c.id);
    expect(await getPublishedCampaignBySlug(c.slug)).toBeNull(); // archived
    expect(await getPublishedCampaignBySlug("no-such-campaign")).toBeNull();
    expect(await getPublishedCampaignBySlug("'; drop table campaigns; --")).toBeNull();
  });

  it("progress is zero until Phase 4, with the goal", async () => {
    const org = await mkOrg();
    const c = await createCampaign(org, ready("Progress"));
    await publishCampaign(org, c.id);
    expect(await getCampaignProgress(c.id)).toEqual({ raisedCents: 0, goalCents: 500000, donorCount: 0 });
    await archiveCampaign(org, c.id);
    expect(await code(getCampaignProgress(c.id))).toBe("not_found");
  });
});

describe("slugs", () => {
  it("stay unique when two campaigns (even in different organisations) have the same title", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const one = await createCampaign(a, ready(`Same Title ${tag}`));
    const two = await createCampaign(a, ready(`Same Title ${tag}`));
    const three = await createCampaign(b, ready(`Same Title ${tag}`)); // collides with a campaign B cannot see
    const slugs = [one.slug, two.slug, three.slug];
    expect(new Set(slugs).size).toBe(3);
    for (const s of slugs) expect(s).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("slugifyTitle always gives something valid", () => {
    expect(slugifyTitle("Clean Water for Hope!")).toBe("clean-water-for-hope");
    expect(slugifyTitle("!!")).toBe("campaign");
    expect(slugifyTitle("Hi")).toBe("hi-campaign");
    expect(slugifyTitle("Café Ünïcode")).toBe("cafe-unicode");
    expect(slugifyTitle("x".repeat(200)).length).toBeLessThanOrEqual(50);
  });

  it("can be edited while a draft, and is locked once published (even after archiving)", async () => {
    const org = await mkOrg();
    const c = await createCampaign(org, ready("Lockable"));
    const edited = await updateCampaign(org, c.id, { slug: `${tag}-my-own-address` });
    expect(edited.campaign.slug).toBe(`${tag}-my-own-address`);
    expect(edited.previousSlug).toBe(c.slug);

    await publishCampaign(org, c.id);
    expect(await code(updateCampaign(org, c.id, { slug: `${tag}-other` }))).toBe("conflict");
    await archiveCampaign(org, c.id);
    expect(await code(updateCampaign(org, c.id, { slug: `${tag}-other` }))).toBe("conflict");
    // sending the same address again is not a change
    await expect(updateCampaign(org, c.id, { slug: `${tag}-my-own-address`, title: "Renamed" })).resolves.toBeTruthy();
  });

  it("refuses an address that another organisation already uses", async () => {
    const a = await mkOrg(); const b = await mkOrg();
    const mine = await createCampaign(a, ready("Mine"));
    const theirs = await createCampaign(b, ready("Theirs"));
    expect(await code(updateCampaign(a, mine.id, { slug: theirs.slug }))).toBe("conflict");
    await expect(updateCampaign(a, mine.id, { slug: "Not Valid!" })).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("publishing rules", () => {
  it("refuses to publish without a title, story and at least one suggested amount, naming each missing field", async () => {
    const org = await mkOrg();
    const empty = await createCampaign(org, { title: "Empty" });
    const err = await publishCampaign(org, empty.id).catch((e) => e);
    expect(err).toMatchObject({ code: "invalid", fields: { story: expect.any(String), suggestedAmountsCents: expect.any(String) } });
    expect(err.fields.title).toBeUndefined();
    expect((await getCampaign(org, empty.id)).status).toBe("draft");

    await updateCampaign(org, empty.id, { story: "   " });
    expect(await code(publishCampaign(org, empty.id))).toBe("invalid"); // blank story still counts as missing
  });

  it("allows a goal of 0 (no goal)", async () => {
    const org = await mkOrg();
    const c = await createCampaign(org, { ...ready("No goal"), goalCents: 0 });
    expect((await publishCampaign(org, c.id)).status).toBe("published");
  });

  it("sets published_at once, and keeps it when republished after archiving", async () => {
    const org = await mkOrg();
    const c = await createCampaign(org, ready("Dates"));
    const first = await publishCampaign(org, c.id);
    expect(first.publishedAt).toBeInstanceOf(Date);
    await archiveCampaign(org, c.id);
    const again = await publishCampaign(org, c.id);
    expect(again.publishedAt?.getTime()).toBe(first.publishedAt?.getTime());
  });

  it("does not let a live campaign be emptied out by an edit", async () => {
    const org = await mkOrg();
    const c = await createCampaign(org, ready("Live edit"));
    await publishCampaign(org, c.id);
    expect(await code(updateCampaign(org, c.id, { story: "" }))).toBe("invalid");
    expect(await code(updateCampaign(org, c.id, { suggestedAmountsCents: [] }))).toBe("invalid");
    expect((await getCampaign(org, c.id)).story).toBe("A real story.");
    await expect(updateCampaign(org, c.id, { story: "Better story" })).resolves.toBeTruthy();
  });
});

describe("input rules", () => {
  it("money is whole cents: sorted, de-duplicated, no floats, no tiny or negative amounts", async () => {
    const org = await mkOrg();
    const c = await createCampaign(org, { title: "Amounts", suggestedAmountsCents: [5000, 2500, 5000] });
    expect(c.suggestedAmountsCents).toEqual([2500, 5000]);
    for (const bad of [[10.5], [-100], [99], [1, 2, 3, 4, 5, 6, 7, 8, 9].map((x) => x * 1000)]) {
      await expect(createCampaign(org, { title: "Bad", suggestedAmountsCents: bad })).rejects.toMatchObject({ name: "ZodError" });
    }
    await expect(createCampaign(org, { title: "Bad goal", goalCents: 12.5 })).rejects.toMatchObject({ name: "ZodError" });
    await expect(createCampaign(org, { title: "Bad goal", goalCents: -1 })).rejects.toMatchObject({ name: "ZodError" });
    await expect(createCampaign(org, { title: "   " })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("starts as a draft with cover-fees allowed", async () => {
    const org = await mkOrg();
    const c = await createCampaign(org, { title: "Defaults" });
    expect(c).toMatchObject({ status: "draft", allowCoverFees: true, goalCents: 0, story: "", publishedAt: null });
  });
});

describe("permissions", () => {
  it("a viewer can see campaigns but not change them; a fundraiser and an admin can; finance cannot edit", () => {
    const user = (role: string) => ({ role, status: "active" });
    expect(() => assertCan(user("viewer"), "campaign.view")).not.toThrow();
    expect(() => assertCan(user("viewer"), "campaign.edit")).toThrowError(expect.objectContaining({ code: "forbidden", status: 403 }));
    expect(() => assertCan(user("finance"), "campaign.edit")).toThrowError(expect.objectContaining({ code: "forbidden" }));
    expect(() => assertCan(user("fundraiser"), "campaign.edit")).not.toThrow();
    expect(() => assertCan(user("admin"), "campaign.edit")).not.toThrow();
    expect(() => assertCan(null, "campaign.view")).toThrowError(expect.objectContaining({ code: "unauthorized", status: 401 }));
  });
});
