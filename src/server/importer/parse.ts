// Reading an uploaded CSV file (Phase 6, Track A). The file arrives as text. Limits are checked BEFORE any
// parsing so a huge or binary file costs almost nothing, and the file is never stored.
import { parse } from "csv-parse/sync";
import { InvalidError } from "../http/errors";

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 5000;
export const MAX_COLUMNS = 30;

export type ParsedCsv = { headers: string[]; rows: string[][] };

export function parseCsv(text: unknown): ParsedCsv {
  if (typeof text !== "string" || text.trim() === "") throw new InvalidError("The file is empty");
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw new InvalidError("The file is too large. The limit is 5 MB.");
  // A control character other than tab, line breaks means this is not a text file (a spreadsheet saved as .xlsx, an image ...).
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) {
    throw new InvalidError("This does not look like a CSV text file. In Excel choose Save As, then CSV UTF-8.");
  }

  let records: string[][];
  try {
    records = parse(text, {
      bom: true, // a leading byte-order mark is dropped, so the first header is not "\uFEFFname"
      skip_empty_lines: true,
      relax_column_count: true, // short or long rows are fixed up below instead of failing the whole file
      relax_quotes: false,
      trim: false,
    }) as string[][];
  } catch {
    throw new InvalidError("This file could not be read as CSV. Check for a quote (\") that is never closed.");
  }

  // Rows where every cell is blank (a line of commas) are skipped like empty lines.
  records = records.filter((r) => r.some((c) => c.trim() !== ""));
  if (records.length === 0) throw new InvalidError("The file is empty");

  const headers = records[0].map((h) => h.trim());
  if (headers.length > MAX_COLUMNS) throw new InvalidError(`The file has too many columns. The limit is ${MAX_COLUMNS}.`);
  if (headers.some((h) => h === "")) throw new InvalidError("Every column needs a heading in the first row");
  const seen = new Set<string>();
  for (const h of headers) {
    const k = h.toLowerCase();
    if (seen.has(k)) throw new InvalidError(`Two columns are both called "${h}". Rename one.`);
    seen.add(k);
  }

  const body = records.slice(1);
  if (body.length === 0) throw new InvalidError("The file has a heading row but no data rows");
  if (body.length > MAX_ROWS) throw new InvalidError(`The file has too many rows. The limit is ${MAX_ROWS.toLocaleString("en-US")}.`);

  const rows = body.map((r) => headers.map((_, i) => (r[i] ?? "").trim()));
  return { headers, rows };
}
