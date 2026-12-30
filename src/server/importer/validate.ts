// Checking one spreadsheet row. Pure functions: no database, no clock except the `today` passed in.
// The rules for amounts, dates and donors are the same as for gifts and donors typed in by hand.
import { z } from "zod";
import { createDonorSchema } from "../crm/schemas";
import { giftMethods } from "../db/schema";
import { amountSchema, receivedOnSchema } from "../gifts/offline";

export type Problem = { field: string; message: string };
export type Checked<T> = { ok: true; value: T; notes: string[] } | { ok: false; problems: Problem[] };

export type DonorRow = { name: string; email: string | null; phone: string | null; tags: string[] };
export type GiftRow = {
  donorEmail: string | null; donorName: string | null; amountCents: number; receivedOn: string;
  method: (typeof giftMethods)[number]; campaignName: string | null; note: string | null;
};

function issues(error: z.ZodError, fallbackField: string): Problem[] {
  return error.issues.map((i) => ({ field: String(i.path[0] ?? fallbackField), message: i.message }));
}

export function checkDonorRow(f: Record<string, string>): Checked<DonorRow> {
  const parsed = createDonorSchema.pick({ name: true, email: true, phone: true, tags: true }).safeParse({
    name: f.name ?? "",
    email: f.email ?? "",
    phone: f.phone ?? "",
    tags: (f.tags ?? "").split(/[;|]/).map((t) => t.trim()).filter(Boolean),
  });
  if (!parsed.success) return { ok: false, problems: issues(parsed.error, "name") };
  return { ok: true, value: parsed.data, notes: [] };
}

/** "$1,234.50", "1234.5", "50" -> cents. Anything else is a problem with a message the person can act on. */
export function parseAmountToCents(text: string): { cents: number } | { error: string } {
  let t = text.trim();
  if (t === "") return { error: "Enter an amount" };
  if (t.startsWith("-") || /^\(.*\)$/.test(t)) return { error: "The amount cannot be negative" };
  t = t.replace(/^\$\s*/, "");
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return { error: "The amount must be a number like 50 or 1,234.50" };
  const whole = m[1].replace(/,/g, "");
  if (whole.length > 9) return { error: "The amount is too large" };
  return { cents: Number(whole) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0") };
}

/** YYYY-MM-DD or M/D/YYYY (month first). Returns the ISO date and whether day and month could be swapped. */
export function normaliseDate(text: string): { iso: string; ambiguous: boolean } | { error: string } {
  const t = text.trim();
  if (t === "") return { error: "Enter the date the gift was received" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return { iso: t, ambiguous: false };
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (!m) return { error: "Use the date format YYYY-MM-DD or MM/DD/YYYY" };
  const [a, b, y] = [Number(m[1]), Number(m[2]), m[3]];
  return { iso: `${y}-${String(a).padStart(2, "0")}-${String(b).padStart(2, "0")}`, ambiguous: a <= 12 && b <= 12 && a !== b };
}

const METHOD_ALIASES: Record<string, (typeof giftMethods)[number]> = {
  cash: "cash", cheque: "cheque", check: "cheque", zelle: "zelle", other: "other",
  "bank transfer": "bank_transfer", bank_transfer: "bank_transfer", "bank-transfer": "bank_transfer", wire: "bank_transfer", ach: "bank_transfer", transfer: "bank_transfer",
};

export function checkGiftRow(f: Record<string, string>, today: Date): Checked<GiftRow> {
  const problems: Problem[] = [];
  const notes: string[] = [];

  const email = createDonorSchema.shape.email.safeParse(f.donorEmail ?? "");
  if (!email.success) problems.push({ field: "donorEmail", message: email.error.issues[0].message });
  const nameText = (f.donorName ?? "").trim();
  if (nameText.length > 120) problems.push({ field: "donorName", message: "Name is too long" });
  const donorEmail = email.success ? email.data : null;
  if (email.success && !donorEmail && !nameText) problems.push({ field: "donorEmail", message: "Say which donor gave this gift: an email or a name" });

  let amountCents = 0;
  const amt = parseAmountToCents(f.amount ?? "");
  if ("error" in amt) problems.push({ field: "amount", message: amt.error });
  else {
    const ok = amountSchema.safeParse(amt.cents);
    if (!ok.success) problems.push({ field: "amount", message: ok.error.issues[0].message });
    else amountCents = amt.cents;
  }

  let receivedOn = "";
  const dt = normaliseDate(f.date ?? "");
  if ("error" in dt) problems.push({ field: "date", message: dt.error });
  else {
    const ok = receivedOnSchema(today).safeParse(dt.iso);
    if (!ok.success) problems.push({ field: "date", message: ok.error.issues[0].message });
    else { receivedOn = dt.iso; if (dt.ambiguous) notes.push("date read as month first"); }
  }

  let method: (typeof giftMethods)[number] = "other";
  const mText = (f.method ?? "").trim().toLowerCase();
  if (mText !== "") {
    const hit = METHOD_ALIASES[mText];
    if (!hit) problems.push({ field: "method", message: "Use cash, cheque, zelle, bank transfer or other" });
    else method = hit;
  }

  const note = (f.note ?? "").trim();
  if (note.length > 500) problems.push({ field: "note", message: "The note is too long" });

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true, notes,
    value: { donorEmail, donorName: nameText || null, amountCents, receivedOn, method, campaignName: (f.campaign ?? "").trim() || null, note: note || null },
  };
}
