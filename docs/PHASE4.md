# Phase 4. Payments: Checkout and webhooks (FR-020 to 027, 028 to 033, 036, 037)

Put this file in the repository as `docs/PHASE4.md`.

Goal: a donor opens a published campaign, gives with a test card on Stripe's own page, and the gift becomes **succeeded only because a verified webhook said so**. Test mode only (FR-036). Syn never sees a card number (FR-029).

| | Track A (You): webhooks | Track B (Friend): Checkout |
|---|---|---|
| Requirements | FR-008, 026, 027, 031 (real fee), SDS 6.3 and 6.4 | FR-020, 021, 023, 024, 025, 028, 029, 030, 032, 033 |
| Branch | `feature/p4-webhooks` | `feature/p4-checkout` |
| Files you own | `src/server/adapters/stripe/webhooks.ts`, `src/server/payments/webhooks.ts`, `src/server/gifts/status.ts`, `src/app/api/v1/webhooks/*`, donor giving history | `src/server/adapters/stripe/checkout.ts`, `src/server/gifts/online.ts`, public checkout and status routes, thank-you page, Connect link |

Recurring gifts (FR-022) and refunds are Phase 7. In this phase the webhook only has to **recognise** `invoice.paid` and `charge.refunded` without breaking (see the table below).

## Step 0: the shared foundation (already written, merge it first)

Patch `Syn_P4_step0.patch` on branch `feature/p4-foundation`. One person pushes it, then both pull. It contains:

- **Migration 0007** (`gifts`, `stripe_events`, two new columns on `organizations`) and **0008** (row-level security on `gifts` plus `public_gift_status()`). Nobody else generates a migration in this phase. If you need a column, ask the owner of the schema (Track A) and wait for the push.
- The `stripe` package (`npm install stripe`).
- `src/server/payments/provider.ts`: the `PaymentProvider` interface and Syn's `ProviderEvent` shape. **This is the contract between the two tracks.** Change it only by agreeing together.
- `src/server/payments/index.ts` (`getPaymentProvider()`), `src/server/adapters/stripe/client.ts` (`getStripe()`, refuses any key that is not `sk_test_`), and two stub files, `checkout.ts` (Track B) and `webhooks.ts` (Track A). Each track replaces only its own file, so the tracks do not collide.
- `tests/integration/gifts-schema.test.ts`.

## The data model in one picture

`gifts` is one table for every gift. Online gifts fill the Stripe columns. Offline and imported gifts (Phase 5 and 6) do not. Money is integer cents.

| Column | Meaning |
|---|---|
| `amount_cents` | the gift itself: what the organisation is meant to receive before fees |
| `charge_cents` | what the donor pays (more than `amount_cents` when they cover fees) |
| `fee_platform_cents` | Syn's 1%. Also sent to Stripe as the application fee |
| `fee_processing_cents` and `fee_processing_final` | estimate at checkout; replaced by the real Stripe fee when the webhook confirms payment, then `final = true` |
| `status` | `pending`, `succeeded`, `failed`, `expired`, `refunded`, `voided` |
| `stripe_checkout_session`, `stripe_payment_intent`, `stripe_invoice` | unique, so one Stripe object can belong to only one gift |
| `donor_id`, `campaign_id` | nullable. An online gift gets its donor when payment is confirmed |

`stripe_events` has a unique `event_id`. It is not tenant data and has no row-level security.

`gifts` has the same `tenant_isolation` policy as donors and campaigns and **no public policy**. The thank-you page uses the function `public_gift_status(gift_id)`, which returns only the status text of one gift. Do not open the table to the public.

**One thing the database does not check:** a gift's `donor_id` and `campaign_id` must belong to the same organisation as the gift. The foreign keys do not check this. Every service that sets them must load the donor or campaign with the organisation filter first, and a test must prove a foreign id is refused.

## The contract between the tracks

**1. The metadata.** Track B puts `{ gift_id, org_id }` in the metadata of the Checkout session **and** in `payment_intent_data.metadata`. Track A reads it to find the gift. Events like `payment_intent.payment_failed` carry only the payment intent's metadata, which is why both are needed.

**2. The gift before Checkout.** Track B creates the gift as `pending` with `amount_cents`, `charge_cents`, `cover_fees` and both fee columns (platform exact, processing estimated), then creates the Checkout session, then saves `stripe_checkout_session` on the gift. If Stripe fails, the gift is set to `failed` and the donor sees an error.

**3. Who changes a gift's status.** Only Track A's code (`src/server/gifts/status.ts`) moves a gift out of `pending`. Track B never sets `succeeded`, not even on the success redirect (FR-027).

**4. Where events arrive.** With direct charges every payment event happens on the organisation's connected account, so it arrives at **`/webhooks/stripe-connect`** and carries `event.account` (`acct_...`). Both routes use the same handler and differ only in the signing secret.

## Gift status rules (Track A implements, Track B relies on them)

| Event | What happens |
|---|---|
| `checkout.session.completed` with `payment_status = paid` | `pending`, `failed` or `expired` becomes `succeeded`. Set `paid_at`, `stripe_payment_intent`, the real processing fee, and the donor. A gift that is already `succeeded`, `refunded` or `voided` is left alone |
| `checkout.session.expired` | `pending` becomes `expired`. Nothing else changes |
| `payment_intent.payment_failed` | `pending` becomes `failed`. A later success still wins, because a donor can retry on the same Checkout page |
| `charge.refunded` | If fully refunded, `succeeded` becomes `refunded`. A partial refund is recorded in `note` of `stripe_events` and the gift stays `succeeded` (partial refunds are not supported in this release) |
| `account.updated` | Set `organizations.stripe_charges_enabled` from `charges_enabled` for the organisation with that `stripe_account_id` |
| `invoice.paid` and anything else | Record the event id, change nothing, answer 200 (recurring is Phase 7) |

Safety checks before `succeeded`: the gift is found **inside the organisation resolved from the event**, and `amount_total` equals the gift's `charge_cents`. If either fails, change nothing, store a `note`, answer 200 (a retry will not fix it), and log it.

## Track A (You): webhooks

Do these in order. Steps 1 to 3 need no Stripe account.

1. **`parseWebhook`** in `src/server/adapters/stripe/webhooks.ts`. Verify the signature with `getStripe().webhooks.constructEvent(rawBody, signature, secret)`, using `STRIPE_WEBHOOK_SECRET` for `platform` and `STRIPE_CONNECT_WEBHOOK_SECRET` for `connect`. A missing or wrong signature throws `InvalidError` (answered 400). Convert to `ProviderEvent`. Unknown types become `{ kind: "ignored" }`. Never return a Stripe type to the caller.
2. **The handler** `processProviderEvent(event)` in `src/server/payments/webhooks.ts`:
   1. Work out the organisation: for events with `accountId`, look it up in `organizations.stripe_account_id`; otherwise use `orgId` from the metadata. No organisation found: store the event with a note and return.
   2. Fetch anything slow **before** the transaction: for `paid`, call `getProcessingFee` (Stripe balance transaction, the `stripe_fee` entry of `fee_details`). Do not call Stripe while a database transaction is open.
   3. In **one** `withTenant(orgId, ...)` transaction: `insert into stripe_events ... on conflict do nothing returning`. No row returned means a duplicate, so stop and answer 200. Otherwise apply the rules above, then set `processed_at`. If anything throws, the whole transaction (including the event row) rolls back, the route answers 500, and Stripe retries.
   4. Two copies of the same event arriving at the same instant must change the gift once. The unique index does this: the second insert waits for the first to commit, then finds the row. Test it.
3. **`src/server/gifts/status.ts`**: small functions the handler calls (`markSucceeded`, `markExpired`, `markFailed`, `markRefunded`), each taking `tx` and refusing illegal moves. This is the only code that writes `gifts.status` for online gifts.
4. **Routes** `src/app/api/v1/webhooks/stripe/route.ts` and `stripe-connect/route.ts`. `POST` only. Read the body with `await req.text()` (never `req.json()`, which breaks the signature), read the `stripe-signature` header, call `parseWebhook` then `processProviderEvent`. Answers: 200 handled or duplicate, 400 bad signature, 500 processing failed. These routes have **no login**, so they must not use `requirePermission`.
5. **FR-008, link gifts to donors.** On `paid`, take the customer email and name from the event, call `findOrCreateDonorByEmail`, and set `gifts.donor_id`. No email: leave `donor_id` empty. Then build `getDonorHistory(orgId, donorId)` and replace the "Giving history" placeholder on the donor page with the list: date, campaign, amount, status. Show succeeded gifts' total at the top.
6. **Tests** in `tests/integration/webhooks.test.ts`. Build `ProviderEvent` objects directly; no Stripe needed:
   - paid event: gift becomes `succeeded`, fee replaced by the real one, donor created and linked;
   - the **same event twice**: gift changes once, one `stripe_events` row;
   - **20 copies in parallel**: one change, no error;
   - failed handling rolls back: make the fee lookup throw, check that the gift is still `pending` and the event row is gone, then retry succeeds;
   - amount mismatch and a gift of another organisation: stays `pending`, event stored with a note;
   - `failed` then `paid` ends `succeeded`; `succeeded` then `expired` or `failed` stays `succeeded`; `voided` never changes;
   - `account.updated` sets `stripe_charges_enabled`;
   - unknown event type and `invoice.paid`: answered 200, nothing changes;
   - a **signature test** with the Stripe package's `webhooks.generateTestHeaderString`: valid signature accepted, altered body rejected, missing header rejected, secret of the wrong route rejected.

## Track B (Friend): Checkout

1. **Connect link.** `POST /api/v1/org/stripe/connect-link` (permission `settings.edit`): create the organisation's Stripe Express account if `stripe_account_id` is empty, save it, return an onboarding URL. A "Connect Stripe" button and status on `/settings`. The button shows "Connected" only when `stripe_charges_enabled` is true, and that flag is set by Track A's `account.updated` handler, never by the browser.
2. **`src/server/gifts/online.ts`** with `createPendingGift(...)` following contract point 2. Use `quote()` from `src/server/fees` for every number. Refuse a campaign that is not published, an organisation that is not `stripe_charges_enabled`, and an amount below $1 or above the maximum. The donor and campaign checks in "One thing the database does not check" apply here.
3. **`createCheckout`** in `src/server/adapters/stripe/checkout.ts`: a one-time `payment` session on the organisation's connected account (`stripeAccount` option), `payment_intent_data.application_fee_amount` = platform fee, the metadata from contract point 1, `success_url` to the thank-you page with the gift id, `cancel_url` back to the campaign page.
4. **Public routes.** `POST /api/v1/public/campaigns/[slug]/checkout` (amount, cover fees, optional email; answers `{ url }`) and `GET /api/v1/public/gifts/[id]/status` using `public_gift_status()` (answers only `{ status }`, 404 for an unknown id). Both need basic input validation with Zod and must not reveal anything else about a gift.
5. **The public page.** Replace the disabled Donate button on `/c/[slug]` with the amount buttons, a custom amount box (typed in dollars, sent as cents), the "cover the fees" checkbox with the live total from `quote()`, and a Give button. Keep the cached page cached: the form is a client component that posts to the route.
6. **Thank-you page** `/c/[slug]/thanks?gift=<id>`: shows "Confirming your gift..." and polls the status route every 2 seconds. Only the status `succeeded` shows "Thank you". `failed` and `expired` show a clear retry message. If the status is still `pending` after 60 seconds, say that the confirmation may take a little longer and that an email will follow. It must never show "Thank you" early.
7. **Campaign progress.** Make `getCampaignProgress` real: the sum of `amount_cents` and the donor count over **succeeded** gifts of that campaign. Show it on the public page. After a gift succeeds, the page must refresh within the cache time (60 seconds is acceptable here; say so in the pull request).
8. **Tests** in `tests/integration/checkout.test.ts` with a fake provider: pending gift numbers match `quote()` for the 40-case table you already have, the $100 case (9,580 and 10,433), a draft or archived campaign is refused, an organisation without charges enabled is refused, a foreign donor or campaign id is refused, and the status route reveals nothing but the status.

## Local setup for both of you (once)

1. Make a free Stripe account and stay in **test mode**. Put the `sk_test_...` key in `.env.local` as `STRIPE_SECRET_KEY`. Enable Connect in the Stripe dashboard (test mode).
2. Install the Stripe CLI and run `stripe login`.
3. In a second terminal, while `npm run dev` runs:
   `stripe listen --forward-to localhost:3000/api/v1/webhooks/stripe --forward-connect-to localhost:3000/api/v1/webhooks/stripe-connect`
   It prints a signing secret starting `whsec_`. Put it in **both** `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET` in `.env.local`, then restart `npm run dev`. If one route still says "bad signature", run two `stripe listen` commands, one per route, each with its own secret.
4. Test cards: `4242 4242 4242 4242` (works), `4000 0000 0000 9995` (declined). Any future date and any 3-digit code.
5. Never commit `.env.local`, a key, or a `whsec_` secret. Test keys only.

## Done when

- [ ] An organisation connects a Stripe test account in the browser and `stripe_charges_enabled` becomes true by itself
- [ ] A test-card gift on a published campaign ends as `succeeded` with the donor created, the real fee stored and the campaign total updated
- [ ] The thank-you page shows "Confirming your gift..." first and "Thank you" only after the webhook
- [ ] The declined card ends as `failed` and the donor can retry
- [ ] `stripe events resend <event id>` does not change the gift a second time
- [ ] A request to the webhook route without a valid signature is answered 400 and changes nothing (`curl -X POST` with any body)
- [ ] The $100 case in the browser: 9,580 cents to the organisation without cover fees, 10,433 charged with cover fees
- [ ] `npm run build` and `npm test` succeed on `main`

## Risks to watch

- **Reading the body as JSON.** The signature is computed over the exact raw text. `await req.text()` only.
- **Trusting the redirect.** The success URL is for the donor's eyes. Only the webhook changes money state.
- **Slow work inside the transaction.** The Stripe fee lookup happens before the transaction opens, never inside it.
- **Test-mode only.** `getStripe()` refuses a live key. Do not remove that check.
- **What was not checked for you.** The Stripe field names used above (`event.account`, `fee_details`, `payment_status`, `application_fee_amount`) come from Stripe's documentation as I know it. The sandbox I work in cannot reach Stripe, so the first real test with the Stripe CLI is where any difference shows up. Fix the adapter, not the contract.
