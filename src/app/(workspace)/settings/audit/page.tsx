import { Suspense } from "react";
import { formatDay } from "@/components/reports/format";
import Pager from "@/components/reports/Pager";
import { requirePageUser } from "@/server/auth/page";
import { AUDIT_ACTIONS } from "@/server/audit";
import { AUDIT_EXPORT_LIMIT, listAudit } from "@/server/audit/queries";
import { redactSecrets } from "@/server/audit/redact";
import { listMembers } from "@/server/team/members";

type SearchParams = Promise<Record<string, string | undefined>>;
const FILTERS = ["action", "entityType", "actorId", "from", "to"] as const;
const ENTITY_TYPES = ["gift", "campaign", "receipt", "user", "invitation", "import", "organization", "subscription", "api_key", "domain"];

const time = (d: Date) => `${formatDay(d.toISOString())}, ${d.toISOString().slice(11, 16)} UTC`;
const pretty = (v: unknown) => JSON.stringify(redactSecrets(v), null, 2);

async function AuditTrail({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePageUser("audit.view");
  const sp = await searchParams;
  const filters = Object.fromEntries(FILTERS.filter((k) => sp[k]).map((k) => [k, sp[k]!]));
  const [people, attempt] = await Promise.all([
    listMembers(user.organizationId),
    listAudit(user.organizationId, { ...filters, page: sp.page ?? 1 }).then((r) => ({ r, ignored: false })).catch(() => null),
  ]);
  // a hand-edited bad filter in the address bar falls back to the plain trail, with a note
  const { r, ignored } = attempt ?? { r: await listAudit(user.organizationId), ignored: true };
  const active: Record<string, string> = ignored ? {} : filters;
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const qs = (extra: Record<string, string> = {}) => {
    const s = new URLSearchParams({ ...active, ...extra }).toString();
    return s ? `?${s}` : "";
  };
  const input = "rounded-md border border-gray-300 px-3 py-2 focus:outline-2 focus:outline-brand";
  const label = "text-sm font-medium text-navy";

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form action="/settings/audit" className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="action" className={label}>Action</label>
            <select id="action" name="action" defaultValue={active.action ?? ""} className={input}>
              <option value="">All</option>
              {AUDIT_ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="entityType" className={label}>Kind of record</label>
            <select id="entityType" name="entityType" defaultValue={active.entityType ?? ""} className={input}>
              <option value="">All</option>
              {ENTITY_TYPES.map((t) => <option key={t} value={t}>{t.replace("_", " ")}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="actorId" className={label}>Person</label>
            <select id="actorId" name="actorId" defaultValue={active.actorId ?? ""} className={input}>
              <option value="">Anyone</option>
              <option value="system">System (webhooks, background jobs)</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.email}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="from" className={label}>From</label>
            <input id="from" name="from" type="date" defaultValue={active.from ?? ""} className={input} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="to" className={label}>To</label>
            <input id="to" name="to" type="date" defaultValue={active.to ?? ""} className={input} />
          </div>
          <button type="submit" className="rounded-md border border-navy px-4 py-2 font-semibold text-navy hover:bg-lavender">Filter</button>
        </form>
        <a href={`/api/v1/audit.csv${qs()}`} className="rounded-md bg-navy px-4 py-2 font-semibold text-white hover:opacity-90">Download CSV</a>
      </div>

      {ignored && <p role="status" className="text-sm text-give">Some filters in the address were not valid and were ignored.</p>}
      {r.total > AUDIT_EXPORT_LIMIT && (
        <p role="status" className="text-sm text-give">
          {r.total.toLocaleString("en-US")} entries match. A download holds the newest {AUDIT_EXPORT_LIMIT.toLocaleString("en-US")}: narrow the dates to get the rest.
        </p>
      )}
      <p className="text-sm text-gray-600">{r.total.toLocaleString("en-US")} {r.total === 1 ? "entry" : "entries"}, newest first. Times are in UTC.</p>

      {r.entries.length === 0 ? (
        <p className="text-gray-500">Nothing matches.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-lavender">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <caption className="sr-only">Audit trail, newest first</caption>
            <thead className="bg-lavender/40 text-navy">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">When</th>
                <th scope="col" className="px-3 py-2 font-semibold">Person</th>
                <th scope="col" className="px-3 py-2 font-semibold">Action</th>
                <th scope="col" className="px-3 py-2 font-semibold">Record</th>
                <th scope="col" className="px-3 py-2 font-semibold">Details</th>
              </tr>
            </thead>
            <tbody>
              {r.entries.map((e) => (
                <tr key={e.id} className="border-t border-lavender align-top">
                  <td className="whitespace-nowrap px-3 py-2">{time(e.createdAt)}</td>
                  <td className="px-3 py-2">{e.actorEmail ?? <span className="text-gray-500">System</span>}</td>
                  <td className="px-3 py-2 font-medium text-navy">{e.action}</td>
                  <td className="px-3 py-2">{e.entityType.replace("_", " ")}{e.entityId && <span className="block max-w-[10rem] truncate text-xs text-gray-500" title={e.entityId}>{e.entityId}</span>}</td>
                  <td className="px-3 py-2">
                    {e.reason && <p className="mb-1">Reason: {e.reason}</p>}
                    {e.before || e.after ? (
                      <details>
                        <summary className="cursor-pointer text-brand underline">Before and after</summary>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <div><p className="text-xs font-semibold text-gray-600">Before</p><pre className="overflow-x-auto rounded bg-lavender/40 p-2 text-xs">{e.before ? pretty(e.before) : "Nothing"}</pre></div>
                          <div><p className="text-xs font-semibold text-gray-600">After</p><pre className="overflow-x-auto rounded bg-lavender/40 p-2 text-xs">{e.after ? pretty(e.after) : "Nothing"}</pre></div>
                        </div>
                      </details>
                    ) : !e.reason && <span className="text-gray-500">No values recorded</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={r.page} pages={pages} hrefFor={(p) => `/settings/audit${qs(p > 1 ? { page: String(p) } : {})}`} />
    </>
  );
}

export default function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Audit trail</h1>
        <p className="mt-1 text-sm text-gray-500">Who changed what, and when. Entries cannot be edited or deleted.</p>
      </div>
      <Suspense fallback={<p className="text-gray-500">Loading...</p>}>
        <AuditTrail searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
