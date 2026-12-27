# Phase 6. CSV import, dashboard and reports

Put this file in the repository as `docs/PHASE6.md`.

Goal: an organisation can bring its existing donors and past gifts into Syn from a spreadsheet, safely and with the option to undo it. Staff open a dashboard that answers "how are we doing?" in one screen, and can run reports and export them as CSV files.

> Requirement numbers: this plan names features in words. Add the matching FR numbers from the SRS next to each heading before you submit it (import, dashboard, reports, export).

| | Track A (You): CSV import | Track B (Friend): dashboard and reports |
|---|---|---|
| Branch | `feature/p6-import` | `feature/p6-reports` |
| Files you own | `src/server/importer/*`, `src/app/api/v1/imports/*`, `src/app/(workspace)/imports/*`, `src/components/imports/*` | `src/server/reports/*`, `src/app/api/v1/dashboard/*`, `src/app/api/v1/reports/*`, `src/app/(workspace)/dashboard/*`, `src/app/(workspace)/reports/*`, `src/components/reports/*` |
| Permissions | `import.run` (admin, finance) | `report.view` (everyone), `donor.export` (admin, finance) for the donor export |

## Step 0: the shared foundation (already written, merge it first)

Patch `Syn_P6_step0.patch` on branch `feature/p6-foundation`. One person pushes it, then both pull. It contains:

- **Migration 0011** adds the `imports` table (kind `donors` or `gifts`, status, column mapping, counts, first 100 row errors) and an `import_id` column on `donors` and `gifts`. **0012** adds row-level security on `imports`. **0013** adds two indexes. Nobody else generates a migration in this phase. If you need a column or an index, ask the other person and wait for the push.
- **Permission** `import.run` (admin and finance).
- **`src/server/csv/format.ts`**: `toCsv(header, rows)`, `csvCell`, `centsToDollars`. **Every CSV file Syn writes must go through it.** It quotes correctly, adds a byte-order mark so Excel shows accented names right, and defuses spreadsheet formulas (a cell starting with `=`, `+`, `-`, `@` or a tab gets a leading apostrophe).
- `purgeOrganisations` now also deletes `imports`.
- The package `csv-parse` for reading files.
- `tests/integration/phase6-foundation.test.ts`.
- The audit action names `import.run` and `import.undone` already exist.

## The rules both tracks rely on

**Which gifts count.** Totals everywhere count gifts with `status = succeeded`, from every source: online, offline and imported. A voided or refunded gift leaves every total. A gift is never deleted. This is the only definition of "raised"; the dashboard and the campaign progress bar must agree with each other.

**Imported gifts.** `source = imported`, `status = succeeded`, fees `0`, `charge_cents` null, `method` and `received_on` set like an offline gift, `paid_at` empty, `import_id` set. They never get a receipt (receipts are refused for `imported` gifts, Phase 5).

**Dates and money.** `received_on` is a calendar date, never a timestamp, and nothing converts time zones. Amounts are integer cents. In CSV files and on screen they are dollars with two decimals; use `centsToDollars` to write them.

**Tenancy.** Every query filters by `organization_id` and runs in `withTenant`, as before. Reports for one organisation never include another's rows.

## Track A (You): CSV import

Two kinds of file: a **donor list** (`name`, `email`, `phone`, `tags`) and a **gift history** (`donor email or name`, `amount`, `date`, `method`, `campaign`, `note`).

1. **`src/server/importer/parse.ts`**: reads the uploaded file text with `csv-parse` (quoted fields, commas and line breaks inside quotes, a BOM, `;` as delimiter is NOT supported). Limits: 5 MB, 5,000 rows, 30 columns; over a limit is refused with a clear message before anything is read. The file must be UTF-8 text. Returns headers and rows. Blank lines are skipped.
2. **`src/server/importer/mapping.ts`**: guesses which column is which field from its header ("E-mail", "Email Address", "Donation Amount", ...) and lets the user correct it. Required fields: donors need `name`; gifts need `amount` and `date` and a way to find the donor.
3. **`src/server/importer/validate.ts`**, one function per row that returns the cleaned values or a list of problems (row number, field, message). Rules:
   - names 1 to 120 characters; email is a valid address, lower-cased; phone at most 30 characters; tags split on `;` or `|`, lower-cased, at most 20;
   - amounts accept `1,234.50`, `$50` and `50`; they must be at least $1 and at most $1,000,000; no negative, zero or text amounts;
   - dates accept `YYYY-MM-DD` and `MM/DD/YYYY`; they must be real dates, not in the future, not before 2000-01-01 (the same rules as offline gifts, share the code with `src/server/gifts/offline.ts` where you can); an ambiguous `01/02/2025` is read as month first and the preview says so;
   - method is one of `cash`, `cheque` (also "check"), `zelle`, `bank_transfer`, `other`; an empty method becomes `other`;
   - a campaign name must match one of the organisation's campaigns exactly (ignoring case); an unknown name is a row problem, not a new campaign;
   - a gift row finds its donor by email first, then by exact name; a donor that is not found is created when the row has an email, otherwise the row is a problem.
4. **Preview before anything is saved.** `POST /api/v1/imports` uploads the file and creates an `imports` row with status `previewed`, the mapping and a preview (first 20 rows as they would be saved, counts of rows that would be created, updated, skipped, or are problems). **Nothing in `donors` or `gifts` changes at this stage.** The file text is held only long enough to answer; do not store it (store the counts and at most 100 errors).
5. **`POST /api/v1/imports/[id]/run`** with the mapping, re-reading the file text sent again (the file is not kept). Runs in **one transaction**, so a failure saves nothing. Status goes `running` then `completed`. Writes one `import.run` audit entry with the counts (never the rows). Donor rows: a new email creates a donor, an existing email (case-insensitive) updates only the empty fields and **never overwrites** a name, phone or consent already stored, and merges tags; a repeat of the same file creates nothing new. Gift rows: duplicates inside the file and against existing imported gifts (same donor, amount, date and method) are skipped, so uploading the same file twice does not double the money. Rows with problems are skipped and counted; the run still completes when at least one row is good, and with zero good rows it fails and saves nothing. After the commit, refresh each affected campaign's public page.
6. **`POST /api/v1/imports/[id]/undo`**: only a `completed` import. Voids the import's gifts (`status = voided`, reason "Import undone", `voided_at`), and removes donors created by the import only when they have no gift at all. Donors that were only updated are left as they are (say so on the screen). Status becomes `undone`, audit `import.undone`. A second undo answers a conflict.
7. **`GET /api/v1/imports`** and **`/[id]`**: history and one import's counts and problems. **`GET /api/v1/imports/[id]/errors.csv`**: the problems as a CSV (row, field, message) through `toCsv`, so a person can fix and re-upload.
8. **Screens** in `src/app/(workspace)/imports/`: history list; new import (choose kind, choose file, mapping table with dropdowns, then the preview with problem rows in red and a "Run import" button); detail page with counts, problems, the download link and an Undo button with a confirmation. Staff without `import.run` do not see the menu item or the screens. Add "Imports" to the sidebar for those who may.
9. **Tests** in `tests/integration/importer.test.ts` and `importer-parse.test.ts`:
   - IM-01: a clean donor file of 50 rows creates 50 donors with `import_id` set; uploading it again creates none;
   - IM-02: an existing donor is updated only where empty; a stored phone is not overwritten; tags merge;
   - IM-03: a gift file creates gifts as `source = imported`, `succeeded`, fees 0, no receipts possible; totals and donor history include them;
   - IM-04: the same gift file twice does not double the money;
   - IM-05: bad rows (bad email, `$0`, `-5`, future date, unknown campaign, text amount) are reported by row and field and nothing for them is saved; an all-bad file saves nothing;
   - IM-06: the preview saves nothing (row counts before and after are equal);
   - IM-07: undo voids the gifts, removes the untouched new donors, leaves donors that have other gifts, and a second undo is refused;
   - IM-08: a failure in the middle of a run rolls everything back (force one with a bad row inserted through a mocked step);
   - IM-09: fundraiser and viewer get 403 on every import route; organisation B cannot read, run or undo A's import and cannot attach B's campaign by name;
   - parser: quotes, embedded commas and line breaks, BOM, blank lines, over 5,000 rows refused, over 5 MB refused, a binary file refused;
   - a donor named `=HYPERLINK("http://x")` is stored as typed (it is only defused when written to a CSV);
   - the audit entry holds counts and no personal data.
   Clean up with `purgeOrganisations`.

## Track B (Friend): dashboard and reports

All queries read from `gifts` (succeeded only, see the rules) and run in `withTenant`. Keep the SQL in `src/server/reports/queries.ts` and cover it with tests, because the numbers are the product.

1. **`src/server/reports/queries.ts`**
   - `getDashboard(orgId, range)`: `range` is `30d`, `90d`, `year` or `all`. Returns total raised, gift count, average gift, number of distinct donors who gave, new donors in the range, **recurring versus one-time is left for Phase 7**, a series of raised per day (or per month for `year` and `all`) with no gaps (a day with no gifts is a zero), the top 5 campaigns and the 10 most recent gifts. Also the split by source (online, offline, imported) and the total of fees paid (platform and processing) for online gifts, so the organisation sees what it kept.
   - `giftsReport(orgId, filters)`: gifts between two dates, optionally by campaign, source or donor, with donor name, campaign, method, amount, fees and net.
   - `donorsReport(orgId, filters)`: each donor's total given, number of gifts, first and last gift date, tags; sortable; "lapsed" filter (gave before but not in the last 12 months).
   - `campaignsReport(orgId)`: each campaign's goal, raised, percent, gift count, status.
   A date range includes the whole last day (use `received_on` for offline and imported, the UTC day of `paid_at` for online, the same as the gift list).
2. **Routes**: `GET /api/v1/dashboard?range=`, `GET /api/v1/reports/{gifts|donors|campaigns}` with the filters as query parameters (`report.view`), and the same with `.csv` or `?format=csv` for a download (`report.view` for gifts and campaigns; **donors CSV needs `donor.export`**, because it contains emails and phone numbers). CSV is built only with `toCsv` and `centsToDollars` from step 0. GET handlers use `perRequest(withErrorHandling(...))`. Cap a report at 50,000 rows and say so in the response if it was cut.
3. **Screens**: replace the placeholder in `src/app/(workspace)/dashboard/page.tsx` (keep the Suspense pattern). A row of big numbers, a line or bar chart of raised over time, top campaigns, recent gifts. Draw the chart with plain SVG, no chart library, in the Syn colours (navy `#0D0B5B`, secondary `#606FFF`, primary `#FF3F3F` for a call to action only, soft `#DFE2FF` for areas), and give it a text alternative and readable labels. A range selector with the default `30d`. An empty organisation shows a friendly "No gifts yet" with a link to record one, never a broken chart or `NaN`. Reports screens with filters, a results table (paginated, 50 per page) and a "Download CSV" button. Add "Reports" to the sidebar.
4. **Tests** in `tests/integration/reports.test.ts` and `csv-export.test.ts`:
   - RP-01: with known gifts (online, offline, imported, one voided, one refunded, one pending, one failed) the dashboard total equals the sum of the succeeded ones only, and equals the campaign progress and the donor totals;
   - RP-02: a range includes the whole last day and excludes the day after; a gift at 23:59 UTC counts on its own day;
   - RP-03: days with no gifts are zeros in the series; an organisation with no gifts returns zeros and empty lists, not errors;
   - RP-04: organisation B's gifts never appear in A's dashboard or reports;
   - RP-05: fees add up: for an online gift with cover-fees the net equals the gift amount;
   - RP-06: viewer and fundraiser can read reports but get 403 on the donor CSV; finance and admin can export; anonymous gets 401;
   - CSV: a donor named `=cmd|' /C calc'!A0` is written with a leading apostrophe; amounts like `1234.50`, commas and quotes in a campaign title are quoted correctly; the file starts with the BOM;
   - a 60,000-gift report is cut at 50,000 and says so (seed with a direct insert).
   Clean up with `purgeOrganisations`.

## Done when

- [ ] Upload a donor CSV: the mapping is guessed, the preview shows the rows and flags the bad ones, nothing is saved until "Run import", then the donors appear in the donor list
- [ ] Upload the same file again: zero created
- [ ] Upload a gift history: the gifts show "Imported" in the gift list, the campaign and the donor totals rise, and no receipt can be issued for them
- [ ] A file with bad rows lists each problem by row, and the problems can be downloaded as a CSV
- [ ] Undo removes the money again and the import shows as undone
- [ ] A fundraiser and a viewer do not see Imports and get 403 on its routes
- [ ] The dashboard totals match the campaign page and the donor page for the same gifts
- [ ] The chart and numbers read well on a phone, and an empty organisation shows a friendly message
- [ ] The gifts and campaigns reports download as CSV and open in Excel with correct names; the donor CSV is refused for a fundraiser
- [ ] `npm run build` and `npm test` succeed on `main`

## Risks to watch

- **One definition of "raised".** If the dashboard, a report and the campaign bar each write their own query, they will disagree. Put the shared rule in one helper and test the three against each other (RP-01).
- **Importing is the riskiest write in the product.** Preview first, one transaction, no overwriting existing data, and undo. A mistake here can double an organisation's income on paper.
- **CSV injection and personal data.** Every CSV goes through `toCsv`. Imports and exports never put emails or phone numbers into the audit trail or the logs.
- **Dates.** Imported and offline dates are calendar dates; do not run them through `new Date()` with a time zone. `MM/DD/YYYY` versus `DD/MM/YYYY` is a real trap: read month first and show the interpreted date in the preview.
- **Big files.** Limits are enforced before parsing; the import runs in one transaction, so keep it inside a few seconds by inserting in batches of 500 rows.
- **Both tracks edit the sidebar.** One adds "Imports", the other "Reports". Edit different lines and resolve the conflict by keeping both.
- **Test cleanup.** Use `purgeOrganisations` or `afterAll` will fail with a foreign key error.
