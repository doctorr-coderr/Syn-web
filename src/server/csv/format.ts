// Writing CSV files (exports, import error reports). One place, so every file Syn produces is safe to open
// in Excel or Google Sheets.
//
// Spreadsheet formula injection: a cell that starts with = + - @ (or a tab or carriage return) can run as a
// formula when the file is opened, so a donor named "=HYPERLINK(...)" could attack whoever exports the list.
// Such cells get a leading apostrophe, which spreadsheets show as plain text.
// Numbers are written as numbers and are never prefixed, so a negative amount stays a number.

export type CsvValue = string | number | boolean | Date | null | undefined;

const DANGEROUS_START = /^[=+\-@\t\r]/;

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  let text = value instanceof Date ? value.toISOString() : value;
  if (DANGEROUS_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Header row plus data rows, joined with CRLF as the CSV standard says. Starts with a BOM so Excel reads UTF-8 names. */
export function toCsv(header: string[], rows: CsvValue[][]): string {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(","));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/** Dollars for a CSV cell from integer cents, always two decimals: 12345 -> "123.45". */
export function centsToDollars(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
