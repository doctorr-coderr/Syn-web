// Message text: placeholders, checking and filling in. PURE (no database, no server imports), so the compose
// screen in the browser uses the very same code as the server that sends.
export const PLACEHOLDERS = ["first_name", "organisation", "campaign_title"] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export type TemplateValues = Record<Placeholder, string>;

export const LIMITS = { nameMax: 80, subjectMax: 200, bodyMax: 5000, smsMax: 320 } as const;

const TOKEN = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Placeholders used in the text that we do not know. Empty means the text is fine. */
export function unknownPlaceholders(text: string): string[] {
  const bad = new Set<string>();
  for (const m of text.matchAll(TOKEN)) if (!(PLACEHOLDERS as readonly string[]).includes(m[1])) bad.add(m[1] || "(empty)");
  // a brace left over after removing every well-formed token is a typo such as "{first_name}" or "{{first_name"
  if (/[{}]/.test(text.replace(TOKEN, ""))) bad.add("a stray { or }");
  return [...bad];
}

export function fillTemplate(text: string, values: TemplateValues): string {
  return text.replace(TOKEN, (_all, name: string) => (PLACEHOLDERS as readonly string[]).includes(name) ? values[name as Placeholder] : "");
}

export const firstNameOf = (fullName: string): string => fullName.trim().split(/\s+/)[0] ?? "";
