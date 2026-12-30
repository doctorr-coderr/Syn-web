// Deciding what an import WOULD do, without doing it. Preview and run both call plan() on the same rows,
// so the preview cannot promise something the run does differently.
import { and, eq, inArray, sql } from "drizzle-orm";
import { campaigns, donors, gifts } from "../db/schema";
import type { Tx } from "../db/tenant";
import { rowToFields, type ImportKind, type Mapping } from "./mapping";
import { checkDonorRow, checkGiftRow, type DonorRow, type GiftRow, type Problem } from "./validate";

export type PlanItem =
  | { row: number; action: "problem"; problems: Problem[] }
  | { row: number; action: "skip"; reason: string; cells: Record<string, string> }
  | { row: number; action: "create_donor"; value: DonorRow; cells: Record<string, string> }
  | { row: number; action: "update_donor"; donorId: string; patch: { phone?: string; tags?: string[] }; cells: Record<string, string> }
  | { row: number; action: "create_gift"; donor: { id: string } | { key: string; name: string; email: string }; value: GiftRow; campaignId: string | null; campaignSlug: string | null; cells: Record<string, string>; notes: string[] };

export type Plan = {
  items: PlanItem[];
  counts: { create: number; update: number; skip: number; problem: number };
  ambiguousDates: number;
};

const lower = (s: string) => s.toLowerCase();
const SQL_CHUNK = 1000;
const chunks = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / SQL_CHUNK) }, (_, i) => list.slice(i * SQL_CHUNK, (i + 1) * SQL_CHUNK));

export async function plan(
  tx: Tx, orgId: string, kind: ImportKind, headers: string[], rows: string[][], map: Mapping, today: Date,
): Promise<Plan> {
  const fieldRows = rows.map((r) => rowToFields(headers, map, r));
  const items: PlanItem[] = kind === "donors"
    ? await planDonors(tx, orgId, fieldRows)
    : await planGifts(tx, orgId, fieldRows, today);
  const counts = { create: 0, update: 0, skip: 0, problem: 0 };
  let ambiguousDates = 0;
  for (const it of items) {
    if (it.action === "problem") counts.problem++;
    else if (it.action === "skip") counts.skip++;
    else if (it.action === "update_donor") counts.update++;
    else counts.create++;
    if (it.action === "create_gift" && it.notes.includes("date read as month first")) ambiguousDates++;
  }
  return { items, counts, ambiguousDates };
}

async function planDonors(tx: Tx, orgId: string, fieldRows: Record<string, string>[]): Promise<PlanItem[]> {
  const checked = fieldRows.map((f) => checkDonorRow(f));
  const emails = new Set<string>();
  const names = new Set<string>();
  for (const c of checked) if (c.ok) (c.value.email ? emails : names).add(c.value.email ?? lower(c.value.name));

  const byEmail = new Map<string, typeof donors.$inferSelect>();
  for (const part of chunks([...emails])) {
    const found = await tx.select().from(donors).where(and(eq(donors.organizationId, orgId), inArray(sql`lower(${donors.email})`, part)));
    for (const d of found) byEmail.set(lower(d.email ?? ""), d);
  }
  const byName = new Set<string>();
  for (const part of chunks([...names])) {
    const found = await tx.select({ name: donors.name }).from(donors)
      .where(and(eq(donors.organizationId, orgId), sql`${donors.email} is null`, inArray(sql`lower(${donors.name})`, part)));
    for (const d of found) byName.add(lower(d.name));
  }

  const seen = new Set<string>();
  return checked.map((c, i): PlanItem => {
    const row = i + 2; // row 1 is the heading
    if (!c.ok) return { row, action: "problem", problems: c.problems };
    const v = c.value;
    const cells = { name: v.name, email: v.email ?? "", phone: v.phone ?? "", tags: v.tags.join("; ") };
    const key = v.email ? `e:${v.email}` : `n:${lower(v.name)}`;
    if (seen.has(key)) return { row, action: "skip", reason: "Repeated earlier in this file", cells };
    seen.add(key);
    if (v.email) {
      const existing = byEmail.get(v.email);
      if (!existing) return { row, action: "create_donor", value: v, cells };
      // An existing donor is only ever FILLED IN, never overwritten.
      const patch: { phone?: string; tags?: string[] } = {};
      if (!existing.phone && v.phone) patch.phone = v.phone;
      const merged = [...new Set([...existing.tags, ...v.tags])];
      if (merged.length > existing.tags.length) patch.tags = merged.slice(0, 20);
      if (Object.keys(patch).length === 0) return { row, action: "skip", reason: "Already in your donor list, nothing new to add", cells };
      return { row, action: "update_donor", donorId: existing.id, patch, cells };
    }
    if (byName.has(lower(v.name))) return { row, action: "skip", reason: "A donor with this name and no email already exists", cells };
    return { row, action: "create_donor", value: v, cells };
  });
}

async function planGifts(tx: Tx, orgId: string, fieldRows: Record<string, string>[], today: Date): Promise<PlanItem[]> {
  const checked = fieldRows.map((f) => checkGiftRow(f, today));
  const emails = new Set<string>();
  const names = new Set<string>();
  for (const c of checked) if (c.ok) { if (c.value.donorEmail) emails.add(c.value.donorEmail); else if (c.value.donorName) names.add(lower(c.value.donorName)); }

  const byEmail = new Map<string, string>(); // email -> donor id
  for (const part of chunks([...emails])) {
    const found = await tx.select({ id: donors.id, email: donors.email }).from(donors)
      .where(and(eq(donors.organizationId, orgId), inArray(sql`lower(${donors.email})`, part)));
    for (const d of found) byEmail.set(lower(d.email ?? ""), d.id);
  }
  const byName = new Map<string, string[]>(); // lower(name) -> donor ids
  for (const part of chunks([...names])) {
    const found = await tx.select({ id: donors.id, name: donors.name }).from(donors)
      .where(and(eq(donors.organizationId, orgId), inArray(sql`lower(${donors.name})`, part)));
    for (const d of found) byName.set(lower(d.name), [...(byName.get(lower(d.name)) ?? []), d.id]);
  }

  const camps = new Map<string, { id: string; slug: string }[]>();
  for (const c of await tx.select({ id: campaigns.id, title: campaigns.title, slug: campaigns.slug }).from(campaigns).where(eq(campaigns.organizationId, orgId))) {
    camps.set(lower(c.title.trim()), [...(camps.get(lower(c.title.trim())) ?? []), { id: c.id, slug: c.slug }]);
  }

  // Gifts already imported (and still counting) for the donors in this file: the same file twice must not double the money.
  const knownIds = new Set([...byEmail.values(), ...[...byName.values()].flat()]);
  const existingKeys = new Set<string>();
  for (const part of chunks([...knownIds])) {
    const found = await tx.select({ donorId: gifts.donorId, amountCents: gifts.amountCents, receivedOn: gifts.receivedOn, method: gifts.method }).from(gifts)
      .where(and(eq(gifts.organizationId, orgId), eq(gifts.source, "imported"), eq(gifts.status, "succeeded"), inArray(gifts.donorId, part)));
    for (const g of found) existingKeys.add(`${g.donorId}|${g.amountCents}|${g.receivedOn}|${g.method}`);
  }

  const seenKeys = new Set<string>();
  return checked.map((c, i): PlanItem => {
    const row = i + 2;
    if (!c.ok) return { row, action: "problem", problems: c.problems };
    const v = c.value;
    const cells: Record<string, string> = {
      donor: v.donorEmail ?? v.donorName ?? "", amount: (v.amountCents / 100).toFixed(2), date: v.receivedOn, method: v.method,
      campaign: v.campaignName ?? "", note: v.note ?? "",
    };
    const problems: Problem[] = [];

    let campaignId: string | null = null;
    let campaignSlug: string | null = null;
    if (v.campaignName) {
      const hit = camps.get(lower(v.campaignName));
      if (!hit) problems.push({ field: "campaign", message: "No campaign has this name" });
      else if (hit.length > 1) problems.push({ field: "campaign", message: "More than one campaign has this name" });
      else { campaignId = hit[0].id; campaignSlug = hit[0].slug; }
    }

    let donor: { id: string } | { key: string; name: string; email: string } | null = null;
    if (v.donorEmail) {
      const id = byEmail.get(v.donorEmail);
      donor = id ? { id } : { key: `e:${v.donorEmail}`, name: v.donorName ?? v.donorEmail, email: v.donorEmail };
    } else if (v.donorName) {
      const ids = byName.get(lower(v.donorName)) ?? [];
      if (ids.length === 0) problems.push({ field: "donorName", message: "No donor has this name. Add the donor's email so Syn can create them." });
      else if (ids.length > 1) problems.push({ field: "donorName", message: "More than one donor has this name. Use their email instead." });
      else donor = { id: ids[0] };
    }
    if (problems.length > 0 || !donor) return { row, action: "problem", problems };

    const who = "id" in donor ? donor.id : donor.key;
    const key = `${who}|${v.amountCents}|${v.receivedOn}|${v.method}`;
    if ("id" in donor && existingKeys.has(key)) return { row, action: "skip", reason: "Already imported: same donor, amount, date and method", cells };
    if (seenKeys.has(key)) return { row, action: "skip", reason: "Repeated earlier in this file", cells };
    seenKeys.add(key);
    return { row, action: "create_gift", donor, value: v, campaignId, campaignSlug, cells, notes: c.notes };
  });
}
