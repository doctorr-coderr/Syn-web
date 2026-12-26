// Receipts (FR-038 to 041, SDS 6.6). The rules:
//  - one receipt per gift at a time: asking again returns the existing one;
//  - a correction adds a row with the SAME number and version + 1; older versions stay untouched;
//  - numbers come only from nextReceiptNumber, inside the transaction that inserts the row;
//  - only SUCCEEDED gifts (online or offline) get one, never imported, voided, refunded, failed, expired or pending;
//  - the row keeps a COPY of the organisation and donor details (content), so an old receipt never changes.
import { and, desc, eq, inArray } from "drizzle-orm";
import { writeAudit } from "../audit";
import { campaigns, donors, gifts, organizations, receipts } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";
import { formatReceiptNumber, nextReceiptNumber } from "./numbering";
import { methodLabel, RECEIPT_TEXT } from "./text";

export type ReceiptContent = {
  receiptNumber: string; // "R-000123"
  version: number;
  issuedAt: string; // ISO time
  organization: { legalName: string; address: string | null; taxId: string };
  donor: { name: string; email: string | null };
  gift: {
    id: string;
    date: string; // "2026-03-14", a calendar date
    amountCents: number;
    /** Only when the donor covered the fees: what they actually paid. */
    totalPaidCents: number | null;
    methodLabel: string;
    campaignTitle: string | null;
  };
  statement: string;
};

type ReceiptRow = typeof receipts.$inferSelect;
export type ReceiptView = Omit<ReceiptRow, "content"> & { numberText: string; content: ReceiptContent };

const view = (r: ReceiptRow): ReceiptView => ({
  ...r,
  numberText: formatReceiptNumber(r.number),
  content: r.content as ReceiptContent,
});

type GiftRow = typeof gifts.$inferSelect;

async function lockGift(tx: Tx, orgId: string, giftId: string): Promise<GiftRow> {
  const [g] = await tx
    .select()
    .from(gifts)
    .where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId)))
    .for("update");
  if (!g) throw new NotFoundError("Gift not found"); // also for another organisation's gift
  return g;
}

function assertReceiptable(g: GiftRow): void {
  if (g.status !== "succeeded" || g.source === "imported") throw new ConflictError(RECEIPT_TEXT.notReceiptable);
}

/** The gift's calendar day: the day it arrived (offline), or the UTC day Stripe confirmed it (online). */
function giftDate(g: GiftRow): string {
  if (g.source === "offline" && g.receivedOn) return g.receivedOn;
  return (g.paidAt ?? g.createdAt).toISOString().slice(0, 10);
}

async function latestFor(tx: Tx, orgId: string, giftId: string): Promise<ReceiptRow | undefined> {
  const [r] = await tx
    .select()
    .from(receipts)
    .where(and(eq(receipts.organizationId, orgId), eq(receipts.giftId, giftId)))
    .orderBy(desc(receipts.version))
    .limit(1);
  return r;
}

async function buildContent(tx: Tx, orgId: string, g: GiftRow, numberText: string, version: number): Promise<ReceiptContent> {
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!org) throw new NotFoundError("Organisation not found");
  if (!org.legalName?.trim() || !org.taxId?.trim()) throw new ConflictError(RECEIPT_TEXT.missingDetails);

  let donor: { name: string; email: string | null } = { name: RECEIPT_TEXT.anonymousDonor, email: null };
  if (g.donorId) {
    const [d] = await tx
      .select({ name: donors.name, email: donors.email })
      .from(donors)
      .where(and(eq(donors.id, g.donorId), eq(donors.organizationId, orgId)));
    if (d) donor = d;
  }
  let campaignTitle: string | null = null;
  if (g.campaignId) {
    const [c] = await tx
      .select({ title: campaigns.title })
      .from(campaigns)
      .where(and(eq(campaigns.id, g.campaignId), eq(campaigns.organizationId, orgId)));
    campaignTitle = c?.title ?? null;
  }
  return {
    receiptNumber: numberText,
    version,
    issuedAt: new Date().toISOString(),
    organization: { legalName: org.legalName.trim(), address: org.address?.trim() || null, taxId: org.taxId.trim() },
    donor,
    gift: {
      id: g.id,
      date: giftDate(g),
      amountCents: g.amountCents,
      totalPaidCents: g.coverFees && g.chargeCents ? g.chargeCents : null,
      methodLabel: methodLabel(g.source, g.method),
      campaignTitle,
    },
    statement: RECEIPT_TEXT.statement,
  };
}

/**
 * Issue the receipt for a gift. Safe to call twice: the second call returns the receipt that exists
 * (created = false). actorUserId is null when the system does it (the background job).
 */
export async function issueReceipt(
  orgId: string, giftId: string, actorUserId: string | null,
): Promise<{ receipt: ReceiptView; created: boolean }> {
  return withTenant(orgId, async (tx) => {
    const g = await lockGift(tx, orgId, giftId); // the lock makes two simultaneous issues take turns
    assertReceiptable(g);
    const existing = await latestFor(tx, orgId, giftId);
    if (existing) return { receipt: view(existing), created: false };

    const number = await nextReceiptNumber(tx, orgId);
    const content = await buildContent(tx, orgId, g, formatReceiptNumber(number), 1);
    // If building the content failed above (missing tax ID), the whole transaction rolls back and the
    // number is not used: there are no gaps.
    const [row] = await tx
      .insert(receipts)
      .values({
        organizationId: orgId, giftId, number, version: 1, content, issuedBy: actorUserId,
        emailStatus: content.donor.email ? "pending" : "no_email",
      })
      .returning();
    await writeAudit(tx, {
      organizationId: orgId, actorUserId, action: "receipt.issued", entityType: "receipt", entityId: row.id,
      after: { number: content.receiptNumber, version: 1, giftId },
    });
    return { receipt: view(row), created: true };
  });
}

/** A correction: same number, version + 1, a fresh copy of today's details. The old version stays. */
export async function reissueReceipt(
  orgId: string, giftId: string, actorUserId: string, reason: string,
): Promise<ReceiptView> {
  const why = (reason ?? "").trim();
  if (why.length < 3) throw new InvalidError(RECEIPT_TEXT.reasonRequired, { reason: RECEIPT_TEXT.reasonRequired });
  return withTenant(orgId, async (tx) => {
    const g = await lockGift(tx, orgId, giftId);
    assertReceiptable(g);
    const latest = await latestFor(tx, orgId, giftId);
    if (!latest) throw new ConflictError(RECEIPT_TEXT.noReceiptYet);

    const version = latest.version + 1;
    const content = await buildContent(tx, orgId, g, formatReceiptNumber(latest.number), version);
    const [row] = await tx
      .insert(receipts)
      .values({
        organizationId: orgId, giftId, number: latest.number, version, content, issuedBy: actorUserId,
        emailStatus: content.donor.email ? "pending" : "no_email",
      })
      .returning();
    await writeAudit(tx, {
      organizationId: orgId, actorUserId, action: "receipt.reissued", entityType: "receipt", entityId: row.id,
      before: { number: content.receiptNumber, version: latest.version },
      after: { number: content.receiptNumber, version, giftId },
      reason: why,
    });
    return view(row);
  });
}

/** All versions of a gift's receipt, newest first. 404 for another organisation's gift. */
export async function getReceiptsForGift(orgId: string, giftId: string): Promise<ReceiptView[]> {
  return withTenant(orgId, async (tx) => {
    const [g] = await tx.select({ id: gifts.id }).from(gifts).where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId)));
    if (!g) throw new NotFoundError("Gift not found");
    const rows = await tx
      .select()
      .from(receipts)
      .where(and(eq(receipts.organizationId, orgId), eq(receipts.giftId, giftId)))
      .orderBy(desc(receipts.version));
    return rows.map(view);
  });
}

export type DonorReceipt = { giftId: string; numberText: string; version: number; issuedAt: Date };

/** FR-040: the receipts of one donor's gifts (the latest version of each), newest first. */
export async function getReceiptsForDonor(orgId: string, donorId: string): Promise<DonorReceipt[]> {
  return withTenant(orgId, async (tx) => {
    const [d] = await tx.select({ id: donors.id }).from(donors).where(and(eq(donors.id, donorId), eq(donors.organizationId, orgId)));
    if (!d) throw new NotFoundError("Donor not found");
    const giftIds = (
      await tx.select({ id: gifts.id }).from(gifts).where(and(eq(gifts.organizationId, orgId), eq(gifts.donorId, donorId)))
    ).map((g) => g.id);
    if (giftIds.length === 0) return [];
    const rows = await tx
      .select()
      .from(receipts)
      .where(and(eq(receipts.organizationId, orgId), inArray(receipts.giftId, giftIds)))
      .orderBy(desc(receipts.issuedAt), desc(receipts.version));
    const seen = new Set<string>();
    const out: DonorReceipt[] = [];
    for (const r of rows) {
      if (seen.has(r.giftId)) continue; // keep only the newest version of each gift's receipt
      seen.add(r.giftId);
      out.push({ giftId: r.giftId, numberText: formatReceiptNumber(r.number), version: r.version, issuedAt: r.issuedAt });
    }
    return out;
  });
}

/** What the gift page's receipt box needs: the versions, and whether a receipt may be issued for this gift. */
export async function getReceiptPanelData(orgId: string, giftId: string) {
  return withTenant(orgId, async (tx) => {
    const [g] = await tx.select().from(gifts).where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId)));
    if (!g) return null;
    const rows = await tx
      .select()
      .from(receipts)
      .where(and(eq(receipts.organizationId, orgId), eq(receipts.giftId, giftId)))
      .orderBy(desc(receipts.version));
    return { receipts: rows.map(view), receiptable: g.status === "succeeded" && g.source !== "imported" };
  });
}

/** The donor's CURRENT email for a gift, or null. A resend goes to where the donor can be reached now. */
export async function getCurrentDonorEmail(orgId: string, giftId: string): Promise<string | null> {
  return withTenant(orgId, async (tx) => {
    const [row] = await tx
      .select({ email: donors.email })
      .from(gifts)
      .innerJoin(donors, and(eq(donors.id, gifts.donorId), eq(donors.organizationId, orgId)))
      .where(and(eq(gifts.id, giftId), eq(gifts.organizationId, orgId)));
    return row?.email ?? null;
  });
}

export async function setReceiptEmailStatus(
  orgId: string, receiptId: string, status: "sent" | "failed" | "no_email" | "pending",
): Promise<void> {
  await withTenant(orgId, (tx) =>
    tx
      .update(receipts)
      .set({ emailStatus: status, emailSentAt: status === "sent" ? new Date() : null })
      .where(and(eq(receipts.id, receiptId), eq(receipts.organizationId, orgId))),
  );
}
