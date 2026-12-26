import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../../src/server/db/client";
import { auditLog, donors, organizations, receipts } from "../../src/server/db/schema";
import { withTenant } from "../../src/server/db/tenant";
import { setEmailSender } from "../../src/server/adapters/email";
import { can, assertCan, ACTIONS } from "../../src/server/permissions";
import { ForbiddenError } from "../../src/server/http/errors";
import { getOrgDetails, updateOrgDetails } from "../../src/server/org/details";
import {
  getReceiptsForDonor, getReceiptsForGift, issueReceipt, reissueReceipt,
} from "../../src/server/receipts/receipts";
import { sendReceiptEmail } from "../../src/server/receipts/send";
import { receiptPdfResponse, runReceiptAction } from "../../src/server/receipts/actions";
import { renderReceiptPdf } from "../../src/server/receipts/pdf";
import { RECEIPT_TEXT } from "../../src/server/receipts/text";
import { closeOwnerPool, purgeOrganisations } from "../helpers/owner";
import { errorCode, errorMessage, FakeEmailSender, makeFixtures, makeTag } from "../helpers/receipt-fixtures";

const tag = makeTag("rc");
const fx = makeFixtures(tag);
const fake = new FakeEmailSender();

beforeAll(() => setEmailSender(fake));
afterEach(() => {
  fake.sent = [];
  fake.failNext = 0;
});
afterAll(async () => {
  setEmailSender(null);
  await purgeOrganisations(fx.orgIds);
  await closeOwnerPool();
  await pool.end();
});

const auditFor = (orgId: string, action: string) =>
  withTenant(orgId, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.organizationId, orgId), eq(auditLog.action, action))));
const startsWithPdf = (b: Buffer | Uint8Array) => Buffer.from(b).subarray(0, 5).toString() === "%PDF-";

describe("OG-04: a receipt for an offline gift", () => {
  it("shows the number, the tax ID, the method 'Zelle', the donor, the date, the amount and the campaign", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const donor = await fx.mkDonor(org.id, { name: "Ada Adams", email: `${tag}-ada@donor.test` });
    const gift = await fx.mkGift(org.id, { donorId: donor.id, amountCents: 5000, method: "zelle", receivedOn: "2026-03-14" });

    const { receipt, created } = await issueReceipt(org.id, gift.id, user.id);
    expect(created).toBe(true);
    expect(receipt.numberText).toBe("R-000001");
    expect(receipt.version).toBe(1);
    expect(receipt.emailStatus).toBe("pending");
    expect(receipt.issuedBy).toBe(user.id);
    expect(receipt.content).toMatchObject({
      receiptNumber: "R-000001",
      organization: { legalName: org.legalName, address: org.address, taxId: org.taxId },
      donor: { name: "Ada Adams", email: `${tag}-ada@donor.test` },
      gift: { id: gift.id, date: "2026-03-14", amountCents: 5000, totalPaidCents: null, methodLabel: "Zelle", campaignTitle: null },
      statement: "No goods or services were provided in exchange for this gift.",
    });
    const entries = await auditFor(org.id, "receipt.issued");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorUserId: user.id, entityType: "receipt", entityId: receipt.id });
  });

  it("labels each offline method, and online gifts 'Card (online)' with the UTC day Stripe confirmed them", async () => {
    const org = await fx.mkOrg();
    const donor = await fx.mkDonor(org.id);
    const cheque = await fx.mkGift(org.id, { donorId: donor.id, method: "cheque" });
    const online = await fx.mkOnlineGift(org.id, { donorId: donor.id });
    expect((await issueReceipt(org.id, cheque.id, null)).receipt.content.gift.methodLabel).toBe("Cheque");
    const r = (await issueReceipt(org.id, online.id, null)).receipt;
    expect(r.content.gift.methodLabel).toBe("Card (online)");
    expect(r.content.gift.date).toBe("2026-04-02");
  });

  it("adds 'Total paid' only when the donor covered the fees; the amount stays the gift amount", async () => {
    const org = await fx.mkOrg();
    const donor = await fx.mkDonor(org.id);
    const covered = await fx.mkOnlineGift(org.id, { donorId: donor.id, amountCents: 10000, coverFees: true, chargeCents: 10433 });
    const plain = await fx.mkOnlineGift(org.id, { donorId: donor.id, amountCents: 10000, coverFees: false, chargeCents: 10000 });
    const a = (await issueReceipt(org.id, covered.id, null)).receipt.content.gift;
    const b = (await issueReceipt(org.id, plain.id, null)).receipt.content.gift;
    expect(a).toMatchObject({ amountCents: 10000, totalPaidCents: 10433 });
    expect(b).toMatchObject({ amountCents: 10000, totalPaidCents: null });
  });

  it("names the campaign, and falls back to 'Anonymous donor' when the gift has no donor yet", async () => {
    const org = await fx.mkOrg();
    const gift = await fx.mkOnlineGift(org.id); // no donor, no campaign
    const c = (await issueReceipt(org.id, gift.id, null)).receipt;
    expect(c.content.donor).toEqual({ name: RECEIPT_TEXT.anonymousDonor, email: null });
    expect(c.emailStatus).toBe("no_email");
  });
});

describe("one receipt per gift", () => {
  it("asking again returns the existing receipt: one row, one audit entry, no new number", async () => {
    const org = await fx.mkOrg();
    const gift = await fx.mkGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    const first = await issueReceipt(org.id, gift.id, null);
    const second = await issueReceipt(org.id, gift.id, null);
    expect(second.created).toBe(false);
    expect(second.receipt.id).toBe(first.receipt.id);
    expect(await getReceiptsForGift(org.id, gift.id)).toHaveLength(1);
    expect(await auditFor(org.id, "receipt.issued")).toHaveLength(1);
  });

  it("two people pressing 'Issue receipt' at the same moment still end with one receipt", async () => {
    const org = await fx.mkOrg();
    const gift = await fx.mkGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    const results = await Promise.all(Array.from({ length: 6 }, () => issueReceipt(org.id, gift.id, null)));
    expect(new Set(results.map((r) => r.receipt.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await getReceiptsForGift(org.id, gift.id)).toHaveLength(1);
  });
});

describe("numbering", () => {
  it("30 receipts issued at once get 30 different, consecutive numbers (no gaps), per organisation", async () => {
    const org = await fx.mkOrg();
    const other = await fx.mkOrg();
    const donor = await fx.mkDonor(org.id);
    const list = [];
    for (let i = 0; i < 30; i++) list.push(await fx.mkGift(org.id, { donorId: donor.id }));
    const made = await Promise.all(list.map((g) => issueReceipt(org.id, g.id, null)));
    expect(made.map((m) => m.receipt.number).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    // another organisation starts from 1 on its own
    const g2 = await fx.mkGift(other.id, { donorId: (await fx.mkDonor(other.id)).id });
    expect((await issueReceipt(other.id, g2.id, null)).receipt.numberText).toBe("R-000001");
  });
});

describe("corrections keep the number and add a version", () => {
  it("version 2 has the same number; version 1 stays byte for byte the same", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const gift = await fx.mkGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    const { receipt: v1 } = await issueReceipt(org.id, gift.id, null);

    const v2 = await reissueReceipt(org.id, gift.id, user.id, "Typo in the donor name");
    expect(v2.number).toBe(v1.number);
    expect(v2.version).toBe(2);
    expect(v2.content.receiptNumber).toBe(v1.content.receiptNumber);

    const all = await getReceiptsForGift(org.id, gift.id);
    expect(all.map((r) => r.version)).toEqual([2, 1]); // newest first
    expect(all[1].content).toEqual(v1.content);
    expect(all[1].issuedAt).toEqual(v1.issuedAt);

    const entries = await auditFor(org.id, "receipt.reissued");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ reason: "Typo in the donor name", actorUserId: user.id });
    expect(entries[0].before).toMatchObject({ version: 1 });
    expect(entries[0].after).toMatchObject({ version: 2 });
  });

  it("needs a reason, and an existing receipt to correct", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const gift = await fx.mkGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    expect(await errorCode(reissueReceipt(org.id, gift.id, user.id, "A valid reason"))).toBe("conflict"); // nothing to correct yet
    await issueReceipt(org.id, gift.id, null);
    expect(await errorCode(reissueReceipt(org.id, gift.id, user.id, "  "))).toBe("invalid");
    expect(await errorCode(reissueReceipt(org.id, gift.id, user.id, "ab"))).toBe("invalid");
    expect(await getReceiptsForGift(org.id, gift.id)).toHaveLength(1);
  });

  it("an old receipt never changes when the donor or the organisation is edited later; a correction picks the new details up", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const donor = await fx.mkDonor(org.id, { name: "Old Name" });
    const gift = await fx.mkGift(org.id, { donorId: donor.id });
    const { receipt: v1 } = await issueReceipt(org.id, gift.id, null);

    await withTenant(org.id, (tx) => tx.update(donors).set({ name: "New Name" }).where(eq(donors.id, donor.id)));
    await db.update(organizations).set({ legalName: "Renamed Foundation", taxId: "99-9999999" }).where(eq(organizations.id, org.id));

    const [stored] = await getReceiptsForGift(org.id, gift.id);
    expect(stored.content).toEqual(v1.content);
    expect(stored.content.donor.name).toBe("Old Name");
    expect(stored.content.organization.taxId).toBe(org.taxId);

    const v2 = await reissueReceipt(org.id, gift.id, user.id, "Details were updated");
    expect(v2.content.donor.name).toBe("New Name");
    expect(v2.content.organization).toMatchObject({ legalName: "Renamed Foundation", taxId: "99-9999999" });
    expect((await getReceiptsForGift(org.id, gift.id))[1].content.donor.name).toBe("Old Name");
  });
});

describe("what is refused", () => {
  it("pending, failed, expired, voided, refunded and imported gifts get no receipt, and burn no number", async () => {
    const org = await fx.mkOrg();
    const donor = await fx.mkDonor(org.id);
    const refused = [
      await fx.mkOnlineGift(org.id, { donorId: donor.id, status: "pending", paidAt: null }),
      await fx.mkOnlineGift(org.id, { donorId: donor.id, status: "failed", paidAt: null }),
      await fx.mkOnlineGift(org.id, { donorId: donor.id, status: "expired", paidAt: null }),
      await fx.mkGift(org.id, { donorId: donor.id, status: "voided", voidedAt: new Date(), voidReason: "mistake" }),
      await fx.mkOnlineGift(org.id, { donorId: donor.id, status: "refunded" }),
      await fx.mkGift(org.id, { donorId: donor.id, source: "imported", method: null, receivedOn: null }),
    ];
    for (const g of refused) {
      expect(await errorCode(issueReceipt(org.id, g.id, null))).toBe("conflict");
      expect(await errorMessage(issueReceipt(org.id, g.id, null))).toBe(RECEIPT_TEXT.notReceiptable);
    }
    const ok = await fx.mkGift(org.id, { donorId: donor.id });
    expect((await issueReceipt(org.id, ok.id, null)).receipt.numberText).toBe("R-000001"); // the refusals used no number
  });

  it("a missing tax ID or legal name is refused with a clear message, and no number is burned", async () => {
    const org = await fx.mkOrg({ details: false });
    const donor = await fx.mkDonor(org.id);
    const gift = await fx.mkGift(org.id, { donorId: donor.id });
    expect(await errorMessage(issueReceipt(org.id, gift.id, null))).toBe("Add your organisation's legal name and tax ID in Settings");
    await db.update(organizations).set({ legalName: "Only A Name" }).where(eq(organizations.id, org.id));
    expect(await errorCode(issueReceipt(org.id, gift.id, null))).toBe("conflict"); // tax ID still missing
    await db.update(organizations).set({ taxId: "11-1111111" }).where(eq(organizations.id, org.id));
    const { receipt } = await issueReceipt(org.id, gift.id, null);
    expect(receipt.numberText).toBe("R-000001");
    expect(receipt.content.organization.address).toBeNull();
  });

  it("another organisation's gift is 'not found' everywhere, and nothing is created", async () => {
    const a = await fx.mkOrg();
    const b = await fx.mkOrg();
    const user = await fx.mkUser(a.id);
    const donorB = await fx.mkDonor(b.id);
    const giftB = await fx.mkGift(b.id, { donorId: donorB.id });
    await issueReceipt(b.id, giftB.id, null);

    expect(await errorCode(issueReceipt(a.id, giftB.id, null))).toBe("not_found");
    expect(await errorCode(reissueReceipt(a.id, giftB.id, user.id, "trying it"))).toBe("not_found");
    expect(await errorCode(getReceiptsForGift(a.id, giftB.id))).toBe("not_found");
    expect(await errorCode(getReceiptsForDonor(a.id, donorB.id))).toBe("not_found");
    expect(await errorCode(sendReceiptEmail(a.id, giftB.id))).toBe("not_found");
    expect(await errorCode(receiptPdfResponse(a.id, giftB.id))).toBe("not_found");
    expect(await errorCode(runReceiptAction(a.id, user.id, giftB.id, { action: "issue" }))).toBe("not_found");
    expect(await getReceiptsForGift(b.id, giftB.id)).toHaveLength(1);
    expect(fake.sent).toHaveLength(0);
  });
});

describe("receipts of one donor (FR-040)", () => {
  it("lists the newest version of each gift's receipt", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const donor = await fx.mkDonor(org.id);
    const g1 = await fx.mkGift(org.id, { donorId: donor.id });
    const g2 = await fx.mkGift(org.id, { donorId: donor.id });
    await fx.mkGift(org.id, { donorId: donor.id }); // no receipt yet
    await issueReceipt(org.id, g1.id, null);
    await issueReceipt(org.id, g2.id, null);
    await reissueReceipt(org.id, g1.id, user.id, "Corrected the date");
    const list = await getReceiptsForDonor(org.id, donor.id);
    expect(list).toHaveLength(2);
    expect(list.find((r) => r.giftId === g1.id)).toMatchObject({ numberText: "R-000001", version: 2 });
    expect(list.find((r) => r.giftId === g2.id)).toMatchObject({ numberText: "R-000002", version: 1 });
  });
});

describe("permissions", () => {
  it("only admin and finance may issue, resend or correct; everyone who can see gifts can download", () => {
    expect(ACTIONS).toContain("receipt.issue");
    expect(can("admin", "receipt.issue")).toBe(true);
    expect(can("finance", "receipt.issue")).toBe(true);
    expect(can("fundraiser", "receipt.issue")).toBe(false);
    expect(can("viewer", "receipt.issue")).toBe(false);
    for (const role of ["admin", "finance", "fundraiser", "viewer"]) expect(can(role, "gift.view")).toBe(true);
    for (const role of ["fundraiser", "viewer"] as const) {
      const user = { id: "u", organizationId: "o", email: "e", role, status: "active" as const };
      expect(() => assertCan(user, "receipt.issue")).toThrow(ForbiddenError); // 403
    }
  });
});

describe("the PDF", () => {
  it("renders %PDF bytes from the stored content", async () => {
    const org = await fx.mkOrg();
    const gift = await fx.mkGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    const { receipt } = await issueReceipt(org.id, gift.id, null);
    const pdf = await renderReceiptPdf(receipt.content);
    expect(startsWithPdf(pdf)).toBe(true);
    expect(pdf.length).toBeGreaterThan(1000);
  });

  it("the download answers application/pdf; ?version picks an older one; a missing version or receipt is 404", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const gift = await fx.mkGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    expect(await errorCode(receiptPdfResponse(org.id, gift.id))).toBe("not_found"); // nothing issued yet
    await issueReceipt(org.id, gift.id, null);
    await reissueReceipt(org.id, gift.id, user.id, "Second version");

    const latest = await receiptPdfResponse(org.id, gift.id);
    expect(latest.headers.get("content-type")).toBe("application/pdf");
    expect(latest.headers.get("content-disposition")).toContain("receipt-R-000001-v2.pdf");
    expect(latest.headers.get("cache-control")).toContain("no-store");
    expect(startsWithPdf(new Uint8Array(await latest.arrayBuffer()))).toBe(true);

    const old = await receiptPdfResponse(org.id, gift.id, 1);
    expect(old.headers.get("content-disposition")).toContain("receipt-R-000001.pdf");
    expect(await errorCode(receiptPdfResponse(org.id, gift.id, 7))).toBe("not_found");
  });
});

describe("the buttons (issue, resend, correct)", () => {
  it("'issue' creates the receipt and emails it once, with the PDF attached; asking again sends nothing more", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const donor = await fx.mkDonor(org.id, { name: "Bea Brown", email: `${tag}-bea@donor.test` });
    const gift = await fx.mkGift(org.id, { donorId: donor.id });

    const first = await runReceiptAction(org.id, user.id, gift.id, { action: "issue" });
    expect(first).toMatchObject({ number: "R-000001", version: 1, emailStatus: "sent" });
    expect(first.emailSentAt).toBeInstanceOf(Date);
    const mails = fake.to(`${tag}-bea@donor.test`);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toContain("R-000001");
    expect(mails[0].text).toContain("Bea Brown");
    expect(mails[0].attachments).toHaveLength(1);
    expect(mails[0].attachments![0]).toMatchObject({ filename: "receipt-R-000001.pdf", contentType: "application/pdf" });
    expect(startsWithPdf(mails[0].attachments![0].content)).toBe(true);

    const again = await runReceiptAction(org.id, user.id, gift.id, { action: "issue" });
    expect(again.number).toBe("R-000001");
    expect(fake.to(`${tag}-bea@donor.test`)).toHaveLength(1);
  });

  it("'resend' sends again; 'reissue' sends the new version; a bad action is refused", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const donor = await fx.mkDonor(org.id, { email: `${tag}-cy@donor.test` });
    const gift = await fx.mkGift(org.id, { donorId: donor.id });
    await runReceiptAction(org.id, user.id, gift.id, { action: "issue" });
    await runReceiptAction(org.id, user.id, gift.id, { action: "resend" });
    expect(fake.to(`${tag}-cy@donor.test`)).toHaveLength(2);

    const fixed = await runReceiptAction(org.id, user.id, gift.id, { action: "reissue", reason: "Wrong spelling" });
    expect(fixed).toMatchObject({ number: "R-000001", version: 2, emailStatus: "sent" });
    const last = fake.to(`${tag}-cy@donor.test`).at(-1)!;
    expect(last.attachments![0].filename).toBe("receipt-R-000001-v2.pdf");
    expect(await errorCode(runReceiptAction(org.id, user.id, gift.id, { action: "reissue" }))).toBe("invalid");
    await expect(runReceiptAction(org.id, user.id, gift.id, { action: "delete" })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("a donor with no email: the receipt exists, status 'no_email', and 'resend' explains why it cannot", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const donor = await fx.mkDonor(org.id, { email: null });
    const gift = await fx.mkGift(org.id, { donorId: donor.id });
    const made = await runReceiptAction(org.id, user.id, gift.id, { action: "issue" });
    expect(made.emailStatus).toBe("no_email");
    expect(await errorMessage(runReceiptAction(org.id, user.id, gift.id, { action: "resend" }))).toBe(RECEIPT_TEXT.noDonorEmail);
    expect(fake.sent).toHaveLength(0);
  });

  it("when the mail server is down: 'issue' still makes the receipt (status failed); 'resend' reports the problem; a later resend works", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const gift = await fx.mkGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    fake.failNext = 2;
    const made = await runReceiptAction(org.id, user.id, gift.id, { action: "issue" });
    expect(made).toMatchObject({ number: "R-000001", emailStatus: "failed" });
    expect(await errorCode(runReceiptAction(org.id, user.id, gift.id, { action: "resend" }))).toBe("conflict");
    const ok = await runReceiptAction(org.id, user.id, gift.id, { action: "resend" });
    expect(ok.emailStatus).toBe("sent");
    expect(fake.sent).toHaveLength(1);
  });

  it("a resend goes to the donor's CURRENT email address", async () => {
    const org = await fx.mkOrg();
    const user = await fx.mkUser(org.id);
    const donor = await fx.mkDonor(org.id, { email: `${tag}-old@donor.test` });
    const gift = await fx.mkGift(org.id, { donorId: donor.id });
    await runReceiptAction(org.id, user.id, gift.id, { action: "issue" });
    await withTenant(org.id, (tx) => tx.update(donors).set({ email: `${tag}-new@donor.test` }).where(eq(donors.id, donor.id)));
    await runReceiptAction(org.id, user.id, gift.id, { action: "resend" });
    expect(fake.to(`${tag}-new@donor.test`)).toHaveLength(1);
  });
});

describe("the receipt table is protected by row-level security", () => {
  it("without an organisation set, no receipts can be read", async () => {
    const org = await fx.mkOrg();
    const gift = await fx.mkGift(org.id, { donorId: (await fx.mkDonor(org.id)).id });
    await issueReceipt(org.id, gift.id, null);
    expect(await db.select().from(receipts).where(eq(receipts.giftId, gift.id))).toHaveLength(0);
  });
});

describe("organisation details (FR-041)", () => {
  it("saves legal name, address and tax ID; an empty text clears a field; only the fields sent change", async () => {
    const org = await fx.mkOrg({ details: false });
    expect(await getOrgDetails(org.id)).toMatchObject({ legalName: null, address: null, taxId: null });
    const saved = await updateOrgDetails(org.id, { legalName: "  Helping Hands Inc  ", taxId: "12-3456789" });
    expect(saved).toMatchObject({ legalName: "Helping Hands Inc", taxId: "12-3456789", address: null });
    await updateOrgDetails(org.id, { address: "1 Main St" });
    expect(await getOrgDetails(org.id)).toMatchObject({ legalName: "Helping Hands Inc", address: "1 Main St" });
    await updateOrgDetails(org.id, { address: "" });
    expect((await getOrgDetails(org.id)).address).toBeNull();
  });

  it("refuses an empty change and texts that are too long; another organisation is untouched", async () => {
    const a = await fx.mkOrg();
    const b = await fx.mkOrg();
    expect(await errorCode(updateOrgDetails(a.id, {}))).toBe("invalid");
    await expect(updateOrgDetails(a.id, { taxId: "x".repeat(51) })).rejects.toMatchObject({ name: "ZodError" });
    await updateOrgDetails(a.id, { legalName: "A Only" });
    expect((await getOrgDetails(b.id)).legalName).toBe(b.legalName);
    expect(await errorCode(updateOrgDetails("00000000-0000-4000-8000-000000000000", { legalName: "Nobody" }))).toBe("not_found");
  });
});
