// Which spreadsheet column is which Syn field. The mapping is { "<column heading>": "<field>" }, a field is
// used by at most one column, and unmapped columns are ignored.
import { InvalidError } from "../http/errors";

export type ImportKind = "donors" | "gifts";

export const FIELDS = {
  donors: ["name", "email", "phone", "tags"],
  gifts: ["donorEmail", "donorName", "amount", "date", "method", "campaign", "note"],
} as const;

export const FIELD_LABELS: Record<string, string> = {
  name: "Name", email: "Email", phone: "Phone", tags: "Tags",
  donorEmail: "Donor email", donorName: "Donor name", amount: "Amount", date: "Date",
  method: "Payment method", campaign: "Campaign", note: "Note",
};

export type Mapping = Record<string, string>;

const GUESSES: Record<string, string[]> = {
  name: ["name", "full name", "donor name", "donor", "contact name", "contact"],
  email: ["email", "e mail", "email address", "e mail address"],
  phone: ["phone", "phone number", "mobile", "telephone", "tel"],
  tags: ["tags", "tag", "labels", "groups"],
  donorEmail: ["donor email", "email", "e mail", "email address", "donor e mail"],
  donorName: ["donor name", "name", "donor", "full name"],
  amount: ["amount", "donation amount", "gift amount", "donation", "gift", "total"],
  date: ["date", "gift date", "donation date", "received", "date received", "received on"],
  method: ["method", "payment method", "type", "payment type", "payment"],
  campaign: ["campaign", "campaign name", "fund", "appeal"],
  note: ["note", "notes", "memo", "reference", "comment"],
};

const norm = (s: string) => s.toLowerCase().replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();

/** A first guess from the headings. Each field takes the first heading that matches; a heading is used once. */
export function guessMapping(kind: ImportKind, headers: string[]): Mapping {
  const map: Mapping = {};
  const usedHeaders = new Set<string>();
  for (const field of FIELDS[kind]) {
    const names = GUESSES[field];
    const header = headers.find((h) => !usedHeaders.has(h) && names.includes(norm(h)));
    if (header) { map[header] = field; usedHeaders.add(header); }
  }
  return map;
}

/** Throws a clear message when the mapping cannot work. Returns the mapping cleaned of unknown or empty entries. */
export function checkMapping(kind: ImportKind, headers: string[], input: unknown): Mapping {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new InvalidError("Choose which column is which");
  const allowed = new Set<string>(FIELDS[kind]);
  const known = new Set(headers);
  const map: Mapping = {};
  const usedFields = new Set<string>();
  for (const [header, field] of Object.entries(input as Record<string, unknown>)) {
    if (field === "" || field === null || field === undefined) continue;
    if (typeof field !== "string" || !allowed.has(field)) throw new InvalidError("Choose a field from the list", { [header]: "Not a field Syn knows" });
    if (!known.has(header)) throw new InvalidError("That column is not in the file", { [header]: "Not a column in this file" });
    if (usedFields.has(field)) throw new InvalidError(`More than one column is set to "${FIELD_LABELS[field]}"`, { [header]: "Already used by another column" });
    usedFields.add(field);
    map[header] = field;
  }
  const has = (f: string) => usedFields.has(f);
  if (kind === "donors" && !has("name")) throw new InvalidError("Choose the column that holds the donor's name", { name: "Required" });
  if (kind === "gifts") {
    if (!has("amount")) throw new InvalidError("Choose the column that holds the amount", { amount: "Required" });
    if (!has("date")) throw new InvalidError("Choose the column that holds the date", { date: "Required" });
    if (!has("donorEmail") && !has("donorName")) throw new InvalidError("Choose a column that tells Syn which donor gave the gift (email or name)", { donorEmail: "Required" });
  }
  return map;
}

/** One row as { field: text } using the mapping. */
export function rowToFields(headers: string[], map: Mapping, row: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((h, i) => { const f = map[h]; if (f) out[f] = row[i] ?? ""; });
  return out;
}
