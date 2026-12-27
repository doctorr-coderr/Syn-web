// CSV import (Phase 6, Track A). Three steps, each its own call:
//   1. preview: read the file, guess the columns, say what WOULD happen. Saves nothing but the import record.
//   2. run:     do it, in ONE transaction, so a failure saves nothing at all.
//   3. undo:    void the imported gifts and remove the donors the import created that have no gifts.
// The file itself is never stored. The run sends it again, and a fingerprint (SHA-256) proves it is the same file.
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, notExists, sql } from "drizzle-orm";
import { z } from "zod";
import { writeAudit } from "../audit";
import { campaigns, donors, gifts, imports } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { ConflictError, InvalidError, NotFoundError } from "../http/errors";
import { checkMapping, guessMapping, type ImportKind, type Mapping } from "./mapping";
import { parseCsv, type ParsedCsv } from "./parse";
import { plan, type Plan, type PlanItem } from "./plan";
import type { Problem } from "./validate";

export type ImportRow = typeof imports.$inferSelect;
export type Actor = { userId: string };
type Stored = { columns: Mapping; fileHash: string };

const MAX_STORED_ERRORS = 100;
const BATCH = 500;
const PREVIEW_ROWS = 20;

const createSchema = z.object({
  kind: z.enum(["donors", "gifts"], { error: "Choose donors or gifts" }),
  filename: z.string({ error: "The file needs a name" }).trim().min(1).max(300).transform((n) => n.split(/[\\/]/).pop() ?? n),
  text: z.string({ error: "The file is missing" }),
  mapping: z.record(z.string(), z.string()).optional(),
});
const textSchema = z.object({ text: z.string({ error: "The file is missing" }), mapping: z.record(z.string(), z.string()) });

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const stored = (row: ImportRow): Stored => (row.mapping as Stored | null) ?? { columns: {}, fileHash: "" };

export type PreviewRow = {
  row: number;
  outcome: "create" | "update" | "skip" | "problem";
  cells: Record<string, string>;
  reason?: string;
  problems?: Problem[];
};
export type ProblemRow = { row: number; field: string; message: string };
export type Preview = {
  import: ImportRow;
  headers: string[];
  sample: string[][]; // the first rows as typed, so the mapping screen can show what each column holds
  mapping: Mapping;
  mappingError: string | null;
  counts: Plan["counts"] | null;
  ambiguousDates: number;
  rows: PreviewRow[];
  problems: ProblemRow[];
};

function toPreviewRow(it: PlanItem): PreviewRow {
  if (it.action === "problem") return { row: it.row, outcome: "problem", cells: {}, problems: it.problems };
  if (it.action === "skip") return { row: it.row, outcome: "skip", cells: it.cells, reason: it.reason };
  if (it.action === "update_donor") return { row: it.row, outcome: "update", cells: it.cells };
  return { row: it.row, outcome: "create", cells: it.cells };
}

function problemList(items: PlanItem[]): ProblemRow[] {
  const out: ProblemRow[] = [];
  for (const it of items) {
    if (it.action !== "problem") continue;
    for (const p of it.problems) { out.push({ row: it.row, field: p.field, message: p.message }); if (out.length >= MAX_STORED_ERRORS) return out; }
  }
  return out;
}

async function loadOwn(tx: Tx, orgId: string, id: string, lock = false): Promise<ImportRow> {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Import not found");
  const q = tx.select().from(imports).where(and(eq(imports.id, id), eq(imports.organizationId, orgId))).limit(1);
  const [row] = await (lock ? q.for("update") : q);
  if (!row) throw new NotFoundError("Import not found");
  return row;
}

/** Plans the file with the mapping; a mapping that cannot work is reported, not thrown, so the screen can show it. */
async function buildPreview(tx: Tx, orgId: string, row: ImportRow, csv: ParsedCsv, mapping: Mapping, today: Date): Promise<Preview> {
  let mappingError: string | null = null;
  let map = mapping;
  try { map = checkMapping(row.kind as ImportKind, csv.headers, mapping); } catch (e) {
    if (!(e instanceof InvalidError)) throw e;
    mappingError = e.message;
  }
  const base = { headers: csv.headers, sample: csv.rows.slice(0, 3), mapping: map, mappingError };
  if (mappingError) {
    const [updated] = await tx.update(imports).set({ mapping: { columns: map, fileHash: stored(row).fileHash }, totalRows: csv.rows.length, errorCount: 0, errors: [] }).where(eq(imports.id, row.id)).returning();
    return { ...base, import: updated, counts: null, ambiguousDates: 0, rows: [], problems: [] };
  }
  const p = await plan(tx, orgId, row.kind as ImportKind, csv.headers, csv.rows, map, today);
  const problems = problemList(p.items);
  const [updated] = await tx.update(imports)
    .set({ mapping: { columns: map, fileHash: stored(row).fileHash }, totalRows: csv.rows.length, errorCount: p.counts.problem, errors: problems })
    .where(eq(imports.id, row.id)).returning();
  return { ...base, import: updated, counts: p.counts, ambiguousDates: p.ambiguousDates, rows: p.items.slice(0, PREVIEW_ROWS).map(toPreviewRow), problems };
}

/** Step 1a: upload. Creates the import record and returns the first preview. Nothing else is saved. */
export async function previewImport(orgId: string, actor: Actor, input: unknown, today = new Date()): Promise<Preview> {
  const data = createSchema.parse(input);
  const csv = parseCsv(data.text);
  return withTenant(orgId, async (tx) => {
    const guess = data.mapping ?? guessMapping(data.kind, csv.headers);
    const [row] = await tx.insert(imports).values({
      organizationId: orgId, createdBy: actor.userId, kind: data.kind, filename: data.filename,
      mapping: { columns: guess, fileHash: sha(data.text) } satisfies Stored, totalRows: csv.rows.length,
    }).returning();
    return buildPreview(tx, orgId, row, csv, guess, today);
  });
}

/** Step 1b: the person changed the column choices. Same file, new mapping, new preview. */
export async function repreviewImport(orgId: string, id: string, input: unknown, today = new Date()): Promise<Preview> {
  const data = textSchema.parse(input);
  const csv = parseCsv(data.text);
  return withTenant(orgId, async (tx) => {
    const row = await loadOwn(tx, orgId, id, true);
    if (row.status !== "previewed") throw new ConflictError("This import has already been run");
    if (stored(row).fileHash !== sha(data.text)) throw new InvalidError("This is not the file that was uploaded for this import. Start a new import.");
    return buildPreview(tx, orgId, row, csv, data.mapping, today);
  });
}

class NothingToImport extends Error {}

export type RunResult = { import: ImportRow; donorsCreated: number; slugs: string[] };

/** Step 2: do it. One transaction: every row is saved or none is. */
export async function runImport(orgId: string, actor: Actor, id: string, input: unknown, today = new Date()): Promise<RunResult> {
  const data = textSchema.parse(input);
  const csv = parseCsv(data.text);
  try {
    return await withTenant(orgId, async (tx) => {
      const row = await loadOwn(tx, orgId, id, true); // the row lock makes a second run wait, then see "completed"
      if (row.status !== "previewed") throw new ConflictError("This import has already been run");
      if (stored(row).fileHash !== sha(data.text)) throw new InvalidError("This is not the file that was uploaded for this import. Start a new import.");
      const kind = row.kind as ImportKind;
      const map = checkMapping(kind, csv.headers, data.mapping);
      // Two imports for one organisation never run at the same moment, so the checks below cannot race.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"import:" + orgId}))`);

      const p = await plan(tx, orgId, kind, csv.headers, csv.rows, map, today);
      if (p.counts.problem === csv.rows.length) throw new NothingToImport();

      const { donorsCreated, slugs } = await apply(tx, orgId, row.id, p.items);
      const problems = problemList(p.items);
      const [done] = await tx.update(imports).set({
        status: "completed", completedAt: new Date(),
        mapping: { columns: map, fileHash: stored(row).fileHash }, totalRows: csv.rows.length,
        createdCount: p.counts.create, updatedCount: p.counts.update, skippedCount: p.counts.skip, errorCount: p.counts.problem, errors: problems,
      }).where(eq(imports.id, row.id)).returning();
      // Counts only: never names, emails or amounts per person.
      await writeAudit(tx, {
        organizationId: orgId, actorUserId: actor.userId, action: "import.run", entityType: "import", entityId: row.id,
        after: { kind, created: p.counts.create, updated: p.counts.update, skipped: p.counts.skip, problemRows: p.counts.problem, donorsCreated },
      });
      return { import: done, donorsCreated, slugs };
    });
  } catch (e) {
    if (e instanceof NothingToImport) {
      await markFailed(orgId, id, csv.rows.length);
      throw new InvalidError("None of the rows could be imported. Fix the problems and upload the file again.");
    }
    throw e;
  }
}

async function markFailed(orgId: string, id: string, total: number): Promise<void> {
  await withTenant(orgId, (tx) =>
    tx.update(imports).set({ status: "failed", completedAt: new Date(), totalRows: total })
      .where(and(eq(imports.id, id), eq(imports.organizationId, orgId), eq(imports.status, "previewed"))),
  ).catch(() => undefined);
}

async function apply(tx: Tx, orgId: string, importId: string, items: PlanItem[]): Promise<{ donorsCreated: number; slugs: string[] }> {
  let donorsCreated = 0;
  const slugs = new Set<string>();

  const newDonors = items.filter((i): i is Extract<PlanItem, { action: "create_donor" }> => i.action === "create_donor");
  for (let i = 0; i < newDonors.length; i += BATCH) {
    const part = newDonors.slice(i, i + BATCH);
    await tx.insert(donors).values(part.map((d) => ({ organizationId: orgId, importId, name: d.value.name, email: d.value.email, phone: d.value.phone, tags: d.value.tags })));
    donorsCreated += part.length;
  }
  for (const u of items) {
    if (u.action !== "update_donor") continue;
    await tx.update(donors).set({ ...u.patch, updatedAt: new Date() }).where(and(eq(donors.id, u.donorId), eq(donors.organizationId, orgId)));
  }

  const creates = items.filter((i): i is Extract<PlanItem, { action: "create_gift" }> => i.action === "create_gift");
  // Donors that the gift file introduces by email: created once each, before their gifts.
  const fresh = new Map<string, { name: string; email: string }>();
  for (const g of creates) if ("key" in g.donor) fresh.set(g.donor.key, { name: g.donor.name, email: g.donor.email });
  const idOf = new Map<string, string>();
  const keys = [...fresh.keys()];
  for (let i = 0; i < keys.length; i += BATCH) {
    const part = keys.slice(i, i + BATCH);
    const made = await tx.insert(donors).values(part.map((k) => ({ organizationId: orgId, importId, name: fresh.get(k)!.name, email: fresh.get(k)!.email }))).returning({ id: donors.id, email: donors.email });
    for (const d of made) idOf.set(`e:${d.email}`, d.id);
    donorsCreated += made.length;
  }
  for (let i = 0; i < creates.length; i += BATCH) {
    const part = creates.slice(i, i + BATCH);
    await tx.insert(gifts).values(part.map((g) => ({
      organizationId: orgId, importId,
      donorId: "id" in g.donor ? g.donor.id : idOf.get(g.donor.key)!,
      campaignId: g.campaignId, amountCents: g.value.amountCents, status: "succeeded" as const, source: "imported" as const,
      method: g.value.method, receivedOn: g.value.receivedOn, note: g.value.note, feeProcessingFinal: true,
    })));
    for (const g of part) if (g.campaignSlug) slugs.add(g.campaignSlug);
  }
  return { donorsCreated, slugs: [...slugs] };
}

export type UndoResult = { import: ImportRow; giftsVoided: number; donorsRemoved: number; slugs: string[] };

/** Step 3: undo. Gifts are voided (never deleted); donors the import created are removed only if they have no gift at all. */
export async function undoImport(orgId: string, actor: Actor, id: string): Promise<UndoResult> {
  return withTenant(orgId, async (tx) => {
    const row = await loadOwn(tx, orgId, id, true);
    if (row.status === "undone") throw new ConflictError("This import has already been undone");
    if (row.status !== "completed") throw new ConflictError("Only a completed import can be undone");
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"import:" + orgId}))`);

    const voided = await tx.update(gifts)
      .set({ status: "voided", voidedAt: new Date(), voidReason: "Import undone", updatedAt: new Date() })
      .where(and(eq(gifts.organizationId, orgId), eq(gifts.importId, id), eq(gifts.status, "succeeded")))
      .returning({ campaignId: gifts.campaignId });
    const removed = await tx.delete(donors)
      .where(and(eq(donors.organizationId, orgId), eq(donors.importId, id),
        notExists(tx.select({ one: sql`1` }).from(gifts).where(eq(gifts.donorId, donors.id)))))
      .returning({ id: donors.id });

    const campaignIds = [...new Set(voided.map((v) => v.campaignId).filter((c): c is string => !!c))];
    const slugs = campaignIds.length === 0 ? [] :
      (await tx.select({ slug: campaigns.slug }).from(campaigns).where(and(eq(campaigns.organizationId, orgId), inArray(campaigns.id, campaignIds)))).map((c) => c.slug);

    const [done] = await tx.update(imports).set({ status: "undone", undoneAt: new Date() }).where(eq(imports.id, id)).returning();
    await writeAudit(tx, {
      organizationId: orgId, actorUserId: actor.userId, action: "import.undone", entityType: "import", entityId: id,
      after: { kind: row.kind, giftsVoided: voided.length, donorsRemoved: removed.length },
    });
    return { import: done, giftsVoided: voided.length, donorsRemoved: removed.length, slugs };
  });
}

export async function listImports(orgId: string): Promise<ImportRow[]> {
  return withTenant(orgId, (tx) =>
    tx.select().from(imports).where(eq(imports.organizationId, orgId)).orderBy(desc(imports.createdAt)).limit(100));
}

export async function getImport(orgId: string, id: string): Promise<ImportRow> {
  return withTenant(orgId, (tx) => loadOwn(tx, orgId, id));
}

export const importColumns = (row: ImportRow): Mapping => stored(row).columns;
