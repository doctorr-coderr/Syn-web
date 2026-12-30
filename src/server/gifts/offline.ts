// Offline gifts (Phase 5, Track A; FR-069, FR-070, FR-072; SDS 6.6). A gift that arrived outside Syn:
// cash, cheque, Zelle, bank transfer. No money moves through Syn and no fee applies (BR-14).
// Every change writes its audit entry in the SAME transaction (FR-068).
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "../audit";
import { findOrCreateDonorByEmailTx } from "../crm/donors";
import { createDonorSchema } from "../crm/schemas";
import { campaigns, donors, giftMethods, gifts } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";

export type Gift = typeof gifts.$inferSelect;
export type Actor = { userId: string };

export const MIN_OFFLINE_CENTS = 100; // $1
export const MAX_OFFLINE_CENTS = 100_000_000; // $1,000,000
export const METHOD_LABELS: Record<(typeof giftMethods)[number], string> = {
  cash: "Cash", cheque: "Cheque", zelle: "Zelle", bank_transfer: "Bank transfer", other: "Other",
};

const reasonSchema = z
  .string({ error: "A reason is required" })
  .trim()
  .min(3, { error: "Give a reason of at least 3 characters" })
  .max(500, { error: "The reason is too long" });

/**
 * A calendar date typed as YYYY-MM-DD. Not a time: there is no time zone to get wrong. It must be a real
 * date, from 2000 on, and not in the future. "Future" allows one day of slack, because a person at UTC+14
 * is already on tomorrow's date while the server (UTC) is not.
 */
export function receivedOnSchema(today: Date) {
  return z
    .string({ error: "Enter the date the gift was received" })
    .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Enter the date as YYYY-MM-DD" })
    .refine((v) => {
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
    }, { error: "That is not a real date" })
    .refine((v) => v >= "2000-01-01", { error: "The date is too far in the past" })
    .refine((v) => {
      const limit = new Date(today.getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10);
      return v <= limit;
    }, { error: "The date cannot be in the future" });
}

export const amountSchema = z
  .number({ error: "Enter an amount" })
  .int({ error: "The amount must be whole cents" })
  .min(MIN_OFFLINE_CENTS, { error: "The smallest gift is $1" })
  .max(MAX_OFFLINE_CENTS, { error: "The largest offline gift is $1,000,000" });

const noteSchema = z.string().trim().max(500, { error: "The note is too long" });

function recordSchema(today: Date) {
  return z
    .object({
      donorId: z.uuid({ error: "Choose a donor" }).optional(),
      newDonor: createDonorSchema.pick({ name: true, email: true, phone: true }).optional(),
      amountCents: amountSchema,
      receivedOn: receivedOnSchema(today),
      method: z.enum(giftMethods, { error: "Choose how the gift was received" }),
      campaignId: z.uuid().nullish(),
      note: noteSchema.nullish().transform((v) => v || null),
    })
    .refine((v) => Boolean(v.donorId) !== Boolean(v.newDonor), {
      error: "Choose an existing donor or enter a new one",
      path: ["donorId"],
    });
}

function editSchema(today: Date) {
  return z.object({
    donorId: z.uuid({ error: "Choose a donor" }),
    amountCents: amountSchema,
    receivedOn: receivedOnSchema(today),
    method: z.enum(giftMethods, { error: "Choose how the gift was received" }),
    campaignId: z.uuid().nullable(),
    note: noteSchema.nullable().transform((v) => v || null),
  }).partial();
}

export type RecordOfflineInput = z.input<ReturnType<typeof recordSchema>>;
export type EditOfflineInput = z.input<ReturnType<typeof editSchema>>;

/** The fields worth keeping in the audit trail. Never anything secret. */
const snapshot = (g: Gift) => ({
  amountCents: g.amountCents, receivedOn: g.receivedOn, method: g.method, donorId: g.donorId,
  campaignId: g.campaignId, note: g.note, status: g.status,
});

/** The donor or campaign must belong to the SAME organisation as the gift. The database does not check this. */
async function assertOwnDonor(tx: Tx, orgId: string, donorId: string) {
  const [d] = await tx.select({ id: donors.id }).from(donors).where(and(eq(donors.id, donorId), eq(donors.organizationId, orgId))).limit(1);
  if (!d) throw new InvalidError("Donor not found", { donorId: "Choose a donor from this organisation" });
}
async function assertOwnCampaign(tx: Tx, orgId: string, campaignId: string) {
  const [c] = await tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId))).limit(1);
  if (!c) throw new InvalidError("Campaign not found", { campaignId: "Choose a campaign from this organisation" });
}

/** Public page addresses whose totals this change affects, so the caller can refresh them after the commit. */
async function slugsFor(tx: Tx, orgId: string, ids: (string | null | undefined)[]): Promise<string[]> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (list.length === 0) return [];
  const rows = await tx.select({ slug: campaigns.slug }).from(campaigns).where(and(eq(campaigns.organizationId, orgId), inArray(campaigns.id, list)));
  return rows.map((r) => r.slug);
}

async function loadOwn(tx: Tx, orgId: string, id: string): Promise<Gift> {
  const [row] = await tx.select().from(gifts).where(and(eq(gifts.id, id), eq(gifts.organizationId, orgId))).limit(1).for("update");
  if (!row) throw new NotFoundError("Gift not found"); // 404, never 403
  return row;
}

function assertOfflineAndLive(g: Gift, what: "edit" | "void") {
  if (g.source !== "offline") {
    throw new InvalidError(
      what === "void" ? "Online gifts are refunded, not voided" : "Only offline gifts can be edited here",
    );
  }
  if (g.status !== "succeeded") throw new ConflictError(`This gift is ${g.status} and cannot be changed`);
}

export async function recordOfflineGift(
  orgId: string, actor: Actor, input: RecordOfflineInput | unknown, today = new Date(),
): Promise<{ gift: Gift; donorCreated: boolean; slugs: string[] }> {
  const data = recordSchema(today).parse(input);
  return withTenant(orgId, async (tx) => {
    let donorId = data.donorId;
    let donorCreated = false;
    if (donorId) {
      await assertOwnDonor(tx, orgId, donorId);
    } else {
      const nd = data.newDonor!;
      if (nd.email) {
        const r = await findOrCreateDonorByEmailTx(tx, orgId, { name: nd.name, email: nd.email, phone: nd.phone });
        donorId = r.donor.id;
        donorCreated = r.created;
      } else {
        const [d] = await tx.insert(donors).values({ organizationId: orgId, name: nd.name, email: null, phone: nd.phone }).returning({ id: donors.id });
        donorId = d.id;
        donorCreated = true;
      }
    }
    if (data.campaignId) await assertOwnCampaign(tx, orgId, data.campaignId);

    const [gift] = await tx.insert(gifts).values({
      organizationId: orgId, donorId, campaignId: data.campaignId ?? null,
      source: "offline", status: "succeeded",
      amountCents: data.amountCents, method: data.method, receivedOn: data.receivedOn, note: data.note,
      // BR-14: offline gifts never carry a fee and never go through a card charge.
      chargeCents: null, coverFees: false, feePlatformCents: 0, feeProcessingCents: 0, feeProcessingFinal: true,
    }).returning();

    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actor.userId, action: "gift.offline_recorded",
      entityType: "gift", entityId: gift.id, before: null, after: { ...snapshot(gift), donorCreated },
    });
    return { gift, donorCreated, slugs: await slugsFor(tx, orgId, [gift.campaignId]) };
  });
}

export async function editOfflineGift(
  orgId: string, actor: Actor, giftId: string, patch: EditOfflineInput | unknown, reason: unknown, today = new Date(),
): Promise<{ gift: Gift; slugs: string[] }> {
  const why = reasonSchema.parse(reason);
  const data = editSchema(today).parse(patch);
  return withTenant(orgId, async (tx) => {
    const current = await loadOwn(tx, orgId, giftId);
    assertOfflineAndLive(current, "edit");
    if (data.donorId) await assertOwnDonor(tx, orgId, data.donorId);
    if (data.campaignId) await assertOwnCampaign(tx, orgId, data.campaignId);

    const changes: Partial<typeof gifts.$inferInsert> = {};
    for (const key of ["donorId", "amountCents", "receivedOn", "method", "campaignId", "note"] as const) {
      if (key in data && data[key] !== undefined && data[key] !== current[key]) (changes as Record<string, unknown>)[key] = data[key];
    }
    if (Object.keys(changes).length === 0) throw new InvalidError("Nothing to change", { _: "Change at least one field" });

    const [gift] = await tx.update(gifts).set(changes).where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId))).returning();
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actor.userId, action: "gift.offline_edited",
      entityType: "gift", entityId: gift.id, before: snapshot(current), after: snapshot(gift), reason: why,
    });
    return { gift, slugs: await slugsFor(tx, orgId, [current.campaignId, gift.campaignId]) };
  });
}

export async function voidOfflineGift(
  orgId: string, actor: Actor, giftId: string, reason: unknown,
): Promise<{ gift: Gift; slugs: string[] }> {
  const why = reasonSchema.parse(reason);
  return withTenant(orgId, async (tx) => {
    const current = await loadOwn(tx, orgId, giftId); // locked: two voids at once run one after the other
    assertOfflineAndLive(current, "void");
    const [gift] = await tx.update(gifts)
      .set({ status: "voided", voidedAt: new Date(), voidReason: why })
      .where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId))).returning();
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actor.userId, action: "gift.voided",
      entityType: "gift", entityId: gift.id, before: snapshot(current), after: snapshot(gift), reason: why,
    });
    return { gift, slugs: await slugsFor(tx, orgId, [gift.campaignId]) };
  });
}
