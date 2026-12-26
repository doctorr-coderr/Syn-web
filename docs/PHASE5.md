# Phase 5. Offline gifts, audit trail and receipts (FR-038 to 041, 067, 068, 069 to 072)

Put this file in the repository as `docs/PHASE5.md`.

Goal: staff can record a gift that arrived outside Syn (cash, cheque, Zelle), edit or void it with a reason, and every change is written to an audit trail. Every successful gift, online or offline, can have a numbered receipt, rendered as a PDF and emailed. No money moves through Syn for offline gifts and they never carry a fee (BR-14).

| | Track A (You): offline gifts and audit | Track B (Friend): receipts |
|---|---|---|
| Requirements | FR-067, 068, 069, 070, 072 | FR-038, 039, 040, 041, 071 |
| Branch | `feature/p5-offline-audit` | `feature/p5-receipts` |
| Files you own | `src/server/gifts/offline.ts`, `src/server/gifts/queries.ts`, `src/server/audit/queries.ts`, `src/app/api/v1/gifts/*` (except `receipt`), `src/app/api/v1/audit/route.ts`, `src/app/(workspace)/gifts/*`, audit wiring in the webhook and campaign code | `src/server/receipts/receipts.ts`, `src/server/receipts/pdf.tsx`, `src/server/jobs/worker.ts`, `src/server/jobs/trigger.ts`, `src/app/api/v1/jobs/run`, `src/app/api/v1/gifts/[id]/receipt`, `src/app/api/v1/org`, `src/components/receipts/*`, the email adapter, the settings form for legal details |

## Step 0: the shared foundation (already written, merge it first)

Patch `Syn_P5_step0.patch` on branch `feature/p5-foundation`. One person pushes it, then both pull. It contains:

- **Migration 0009** (`audit_log`, `receipts`, `receipt_counters`, `jobs`, and `legal_name`, `address`, `tax_id` on `organizations`) and **0010** (row-level security on the three tenant tables, and the rule that the app role can only add and read audit entries, never change or delete them). Nobody else generates a migration in this phase. If you need a column, ask Track A to add it and wait for the push.
- `writeAudit(tx, entry)` in `src/server/audit/index.ts` and the list of action names.
- `enqueueJob(tx, job)` in `src/server/jobs/queue.ts`, with a dedupe key so repeating it is harmless.
- `nextReceiptNumber(tx, orgId)` and `formatReceiptNumber(n)` in `src/server/receipts/numbering.ts` (atomic, no duplicates, no gaps).
- Three new permissions: `gift.edit_offline` (admin, finance), `receipt.issue` (admin, finance), `audit.view` (admin).
- Two stubs that Track B fills in: `triggerJobs()` in `src/server/jobs/trigger.ts` and `ReceiptPanel` in `src/components/receipts/ReceiptPanel.tsx`.
- `tests/helpers/owner.ts` with `purgeOrganisations(ids)`: **use it in `afterAll` of any test that creates audit entries.** The app role cannot delete them (on purpose), so cleanup must run as the owner.
- `tests/integration/phase5-foundation.test.ts`.

## The rules both tracks rely on

**Gifts.** One table, `source` is `online`, `offline` or `imported`.

| | online | offline |
|---|---|---|
| `status` | set only by webhooks | `succeeded` when recorded; `voided` after a void |
| `amount_cents` | the gift | the gift |
| `charge_cents`, fees | filled | `null` and `0`, always (BR-14) |
| `method` | none | `cash`, `cheque`, `zelle`, `bank_transfer`, `other` |
| `received_on` | none | the date it arrived (a date, no time zone) |
| `note` | none | a reference, such as a cheque number |
| `paid_at` | when Stripe confirmed | none |

Totals count `succeeded` only. A voided gift stays in the table with `voided_at` and `void_reason` and leaves every total. A gift is never deleted.

**The audit trail.** `writeAudit` is called inside the same transaction as the change. A rolled-back change leaves no entry, and a change never exists without one. Entries never contain secrets, tokens or card data. `before` and `after` hold only the fields that matter (for a gift: amount, date, method, donor, campaign, note, status).

**Receipts.**
- One receipt per gift at a time. Asking again returns the existing one. A correction adds a row with the **same number and version + 1**, and the older version stays.
- Numbers come only from `nextReceiptNumber`, inside the transaction that inserts the receipt row.
- Receipts are issued for `succeeded` gifts only, online or offline. Never for `imported`, `voided`, `refunded`, `failed`, `expired` or `pending` gifts.
- The receipt keeps a **copy** of the organisation and donor details in `content`, so an old receipt never changes when someone edits a donor or the organisation later.
- The amount on a receipt is the gift amount (`amount_cents`). When the donor covered the fees, add a line "Total paid" with `charge_cents`. The exact wording needs client review (OD-03), so keep all receipt text in one file where it is easy to change.

**The contract for automatic receipts (FR-038).** Track A's webhook, when it marks an online gift `succeeded`, calls `enqueueJob(tx, { type: "issue_receipt", organizationId, payload: { giftId }, dedupeKey: "issue_receipt:" + giftId })` inside the same transaction, and after the commit calls `triggerJobs()`. Track B's worker handles the job type `issue_receipt`: issue the receipt, render the PDF, email it. Until Track B merges, the job simply waits in the table.

## Track A (You): offline gifts and audit

1. **`src/server/gifts/offline.ts`**
   - `recordOfflineGift(orgId, actor, input)`: input is `{ donorId }` or `{ newDonor: { name, email?, phone? } }`, `amountCents`, `receivedOn`, `method`, `campaignId?`, `note?`. A new donor with an email goes through `findOrCreateDonorByEmailTx` (so a repeat email reuses the donor). Creates the gift as `source = offline`, `status = succeeded`, fees `0`, `charge_cents = null`, and writes `gift.offline_recorded` in the same transaction.
   - Validation: amount at least $1 and at most $1,000,000 in whole cents; `receivedOn` is a real date, **not in the future**, not before 2000-01-01; method is one of the five; `note` at most 500 characters; the donor and the campaign must belong to the **same organisation** (load each with the organisation filter; the database does not check this).
   - `editOfflineGift(orgId, actor, giftId, patch, reason)`: only an offline gift that is `succeeded`. A reason of at least 3 characters is required. Lock the row `for update`, apply the patch, write `gift.offline_edited` with `before` and `after` and the reason. A patch that changes nothing is refused ("Nothing to change").
   - `voidOfflineGift(orgId, actor, giftId, reason)`: only an offline gift that is `succeeded`. Sets `status = voided`, `voided_at`, `void_reason`, writes `gift.voided`. Voiding twice answers a conflict, never a second entry. Online gifts are refunded, not voided (Phase 7), so answer a clear error for them.
   - After any change that affects a campaign's total, call `refreshPublicPage(campaign.slug)` from `src/server/campaigns/cache.ts`.
2. **`src/server/gifts/queries.ts`**: `listGifts(orgId, { source, status, campaignId, donorId, from, to, page })` newest first, 25 per page, each row with the donor name and campaign title; `getGift(orgId, id)` (404 for another organisation's gift). Every query filters by `organization_id` as well as relying on row-level security.
3. **Routes** under `/api/v1/gifts` (the folder exists): `GET` list (`gift.view`), `POST /offline` (`gift.record_offline`), `GET /[id]` (`gift.view`), `PATCH /[id]` (`gift.edit_offline`, body includes `reason`), `POST /[id]/void` (`gift.edit_offline`, body `{ reason }`). GET handlers use `perRequest(withErrorHandling(...))`. The actor for the audit entry is `requirePermission`'s user.
4. **Pages** in `src/app/(workspace)/gifts/` (folders exist; remember the Suspense and `await connection()` rules, because the form needs today's date):
   - list with filters (online or offline, status, campaign) and a clear "Offline" badge (FR-070);
   - `/gifts/new` record form: donor search box (existing donor) or "new donor" fields, amount typed in dollars, date, method, campaign, note;
   - `/gifts/[id]` detail: all fields, the audit entries for this gift, an Edit form and a Void button (with a reason box) for offline gifts if the user may, and `<ReceiptPanel giftId canIssue />` from `src/components/receipts/ReceiptPanel`.
   - A viewer sees the list and detail but no record, edit or void controls.
5. **Audit wiring** (FR-068), each inside the existing transaction:
   - webhook status changes: in `applyTransition`, write `gift.status_changed` with actor `null`, before and after status and the Stripe event id in `after`;
   - when the webhook marks a gift `succeeded`: `enqueueJob(...)` as in the contract, `triggerJobs()` after commit, and `refreshPublicPage` for the campaign so the raised total updates at once (this closes the 60-second lag);
   - campaign publish and archive: `campaign.published` and `campaign.archived` in `setStatus` in the campaigns service.
   - Do **not** touch sign-in, team or import audit in this phase. Those are wired in Phase 7 together with the audit screen.
6. **`GET /api/v1/audit`** (`audit.view`, admin only): `listAudit(orgId, { entityType, entityId, action, page })`, newest first, 50 per page, with the actor's email. There is no screen yet (Phase 7). The gift detail page shows the entries for that one gift by calling the same function.
7. **Tests** in `tests/integration/offline-gifts.test.ts` and `audit-wiring.test.ts`:
   - OG-01: a $50 cash gift for an existing donor: succeeded, fees 0, no `charge_cents`, shown in `getDonorHistory` and counted in the campaign progress;
   - OG-02: no amount, a zero or negative amount, a future date, a bad method are all refused;
   - OG-03: a new donor with an email is created and linked; the same email again reuses that donor;
   - OG-05: void leaves progress and donor totals, keeps the row, and the audit entry holds the original values and the reason; voiding twice is refused; editing a voided gift is refused;
   - OG-06: a viewer cannot record, a fundraiser cannot edit or void (but can record), and organisation A cannot see, edit or void B's gift, and cannot attach B's donor or campaign to its own gift;
   - an edit writes `before` and `after`; a rolled-back edit leaves no audit entry; 20 simultaneous voids of one gift produce exactly one void and one entry;
   - the webhook writes `gift.status_changed` and enqueues exactly one `issue_receipt` job even if the event arrives twice;
   - the audit trail is per organisation and the API is admin only.
   Clean up with `purgeOrganisations` from `tests/helpers/owner.ts`.

## Track B (Friend): receipts

1. **Organisation details** (FR-041). `GET` and `PATCH /api/v1/org` (`settings.edit`) for `legalName`, `address`, `taxId`, and a form on the Settings page below the Stripe box. Issuing a receipt is refused with a clear message ("Add your organisation's legal name and tax ID in Settings") until `legalName` and `taxId` are filled.
2. **`src/server/receipts/receipts.ts`**:
   - `issueReceipt(orgId, giftId, actorUserId | null)`: follows the rules above. One transaction: lock the gift, check it is receiptable, return the existing latest receipt if there is one, otherwise take the next number, build `content` (receipt number text, organisation legal name, address and tax ID, donor name and email, gift date, amount, payment method, campaign, and the statement "No goods or services were provided in exchange for this gift."), insert the row with `email_status` = `pending` (or `no_email` when the donor has no email), write `receipt.issued`.
   - `reissueReceipt(orgId, giftId, actorUserId, reason)`: same number, version + 1, new snapshot, `receipt.reissued` with the reason. A reason is required.
   - `getReceiptsForGift(orgId, giftId)` newest version first, and `getReceiptsForDonor(orgId, donorId)` for FR-040.
   - Gift date: `paid_at` for online gifts (in the organisation's calendar day, use UTC date for now and say so), `received_on` for offline gifts. Payment method: "Card (online)" or the offline method's label ("Zelle", "Cheque", ...).
3. **PDF**: `src/server/receipts/pdf.tsx` renders from the stored `content`, never from live data, with `@react-pdf/renderer` (you add the package). Rendered on request, never stored. If that library does not work with this Next.js version, use `pdfkit` instead and say so in the pull request. Syn colours, one page, readable when printed in black and white.
4. **Email and the worker**:
   - extend `EmailMessage` with optional `attachments` (`{ filename, content: Buffer, contentType }`); the console sender prints the file name and size; add an SMTP sender (`nodemailer`) used only when `SMTP_URL` is set (a Mailtrap sandbox inbox is fine);
   - `src/server/jobs/worker.ts` `runDueJobs()`: takes up to 20 due jobs with `FOR UPDATE SKIP LOCKED`, runs them, on failure retries with growing delays (1, 5, 15, 60 minutes) up to `max_attempts`, then `failed`. Job type `issue_receipt`: issue the receipt, render, email, set `email_status` to `sent` or `failed`;
   - `POST /api/v1/jobs/run` (the folder exists) protected by the `x-jobs-secret` header equal to `JOBS_SECRET`; a wrong or missing secret is 401 and runs nothing; fill `triggerJobs()` so it starts the worker without blocking and without ever throwing. Add a scheduled GitHub Action file `.github/workflows/jobs.yml` that calls the route every 5 minutes (it can be disabled until there is a public address).
5. **Routes and screen**:
   - `GET /api/v1/gifts/[id]/receipt` returns the latest version as a PDF (`gift.view`), `?version=` for older ones;
   - `POST /api/v1/gifts/[id]/receipt` with `{ action: "issue" | "resend" | "reissue", reason? }` (`receipt.issue`);
   - fill in `ReceiptPanel`: number and date, "Download PDF", "Resend email", "Correct receipt" (with a reason), version history, and an "Issue receipt" button when none exists yet. Hide the buttons unless `canIssue`.
   - On the donor page's giving history, show the receipt number next to each gift that has one (do this after Track A's PR is merged, to avoid a conflict).
6. **Tests** in `tests/integration/receipts.test.ts` and `jobs.test.ts`:
   - OG-04: a receipt for an offline Zelle gift shows the number, the organisation's tax ID and the method "Zelle";
   - an online succeeded gift: the worker issues and sends one receipt with an attachment (use a fake email sender); a second `issue_receipt` job for the same gift does not create a second receipt or email;
   - numbering: 30 receipts at once get 30 different consecutive numbers; a correction keeps the number and adds version 2 while version 1 stays unchanged; an old receipt's content does not change when the donor or organisation is edited;
   - refusals: `pending`, `failed`, `voided`, `refunded`, `imported` gifts get no receipt; missing tax ID is refused with the message; another organisation's gift is "not found";
   - permissions: fundraiser and viewer cannot issue (403); anyone with `gift.view` can download;
   - worker: a failing email is retried later and ends `failed` after five attempts; two workers at the same time never run one job twice; a wrong jobs secret is 401;
   - the PDF route returns `application/pdf` bytes that start with `%PDF`.

## Done when

- [ ] A cash gift for a new donor is recorded in the browser: the donor is created, the gift shows "Offline" in the gift list and in the donor's history, and the campaign total rises
- [ ] Voiding it needs a reason, removes it from the totals, and keeps the row; the gift page shows the audit entry with the original amount
- [ ] A viewer sees gifts but no buttons; a fundraiser can record but not void
- [ ] A test-card gift (Phase 4 setup) makes a receipt appear by itself within a minute, and the email text appears in the `npm run dev` terminal with a PDF attachment
- [ ] Opening the downloaded PDF shows the number, organisation name and tax ID, donor, date, amount, method and campaign
- [ ] A correction makes version 2 with the same number, and version 1 is still downloadable
- [ ] `GET /api/v1/audit` as admin lists the entries; as a fundraiser it answers 403
- [ ] `npm run build` and `npm test` succeed on `main`

## Risks to watch

- **Both tracks edit the gift detail page.** Track A owns the page. Track B only fills in `ReceiptPanel`. Do not edit each other's files.
- **Audit inside the transaction.** An audit write after the commit can be lost. A write that happens in a separate connection is not the same transaction.
- **Dates.** `received_on` is a calendar date. Compare it with today's date on the server and do not convert time zones.
- **Edits and voids racing.** Always lock the gift row `for update` before checking its status.
- **Receipt wording.** The final text needs client review (OD-03). Keep it in one place.
- **Test cleanup.** Audit rows cannot be deleted by the app role, so use `purgeOrganisations`, or `afterAll` will fail with a foreign key error.
