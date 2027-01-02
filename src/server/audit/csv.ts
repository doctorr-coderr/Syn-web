// The audit trail as a CSV file. Built only with toCsv, so formulas in names or reasons are defused.
import { toCsv } from "../csv/format";
import type { AuditRow } from "./queries";
import { redactSecrets } from "./redact";

const json = (v: unknown) => (v === null || v === undefined ? "" : JSON.stringify(redactSecrets(v)));

export function auditCsv(entries: AuditRow[]): string {
  return toCsv(
    ["When (UTC)", "Person", "Action", "Record type", "Record id", "Reason", "Before", "After"],
    entries.map((e) => [e.createdAt, e.actorEmail ?? "System", e.action, e.entityType, e.entityId, e.reason, json(e.before), json(e.after)]),
  );
}
