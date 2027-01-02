import { relations, sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

// ---------- shared column helpers ----------
const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date());

// ---------- tables ----------
export const organizations = pgTable("organizations", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  tier: text("tier", { enum: ["free", "plus"] }).notNull().default("free"),
  // Stripe Connect (SDS D-04): the organisation's own connected account. Set when it connects (Phase 4).
  stripeAccountId: text("stripe_account_id").unique(),
  // Set only by the account.updated webhook, never by the browser.
  stripeChargesEnabled: boolean("stripe_charges_enabled").notNull().default(false),
  // What a receipt must show about the organisation (FR-041). Filled in on the settings page (Phase 5).
  legalName: text("legal_name"),
  address: text("address"),
  taxId: text("tax_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const userRoles = ["admin", "finance", "fundraiser", "viewer"] as const;

export const users = pgTable("users", {
  id: id(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: userRoles }).notNull().default("viewer"),
  status: text("status", { enum: ["active", "invited", "deactivated"] }).notNull().default("active"),
  // Sign-in lockout (SDS section 8): 5 wrong passwords lock the account for 15 minutes.
  failedLoginAttempts: integer("failed_login_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable("sessions", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Only the hash of the cookie token is stored, never the token itself.
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// Password reset links: single use, valid for 1 hour. Only the hash of the token is stored.
export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const donors = pgTable(
  "donors",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    tags: text("tags").array().notNull().default([]),
    consentEmail: boolean("consent_email").notNull().default(false),
    consentSms: boolean("consent_sms").notNull().default(false),
    // Set when the donor was created by a CSV import, so the import can be undone (Phase 6).
    importId: uuid("import_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("donors_org_email_idx").on(t.organizationId, t.email),
    index("donors_org_import_idx").on(t.organizationId, t.importId),
    // One donor per email inside an organisation, whatever the letter case (FR-011).
    // Donors without an email are not affected.
    uniqueIndex("donors_org_lower_email_uniq")
      .on(t.organizationId, sql`lower(${t.email})`)
      .where(sql`${t.email} is not null`),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    email: text("email").notNull(),
    role: text("role", { enum: userRoles }).notNull(),
    // Only the hash of the link token is stored, never the token itself.
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: uuid("invited_by").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("invitations_org_email_idx").on(t.organizationId, t.email)],
);

// ---------- relations (used by db.query.* with `with: { ... }`) ----------
export const organizationsRelations = relations(organizations, ({ many }) => ({
  users: many(users),
  donors: many(donors),
  invitations: many(invitations),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  organization: one(organizations, { fields: [users.organizationId], references: [organizations.id] }),
  sessions: many(sessions),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const donorsRelations = relations(donors, ({ one }) => ({
  organization: one(organizations, { fields: [donors.organizationId], references: [organizations.id] }),
}));

export const invitationsRelations = relations(invitations, ({ one }) => ({
  organization: one(organizations, { fields: [invitations.organizationId], references: [organizations.id] }),
  inviter: one(users, { fields: [invitations.invitedBy], references: [users.id] }),
}));
// ---------- campaigns (Phase 3) ----------
export const campaignStatuses = ["draft", "published", "archived"] as const;

export const campaigns = pgTable(
  "campaigns",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    // Unique across the whole system: it is the public address /c/<slug>.
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    story: text("story").notNull().default(""),
    // Money is integer cents. 0 means "no goal".
    goalCents: integer("goal_cents").notNull().default(0),
    suggestedAmountsCents: integer("suggested_amounts_cents").array().notNull().default([]),
    allowCoverFees: boolean("allow_cover_fees").notNull().default(true),
    status: text("status", { enum: campaignStatuses }).notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("campaigns_org_idx").on(t.organizationId, t.status)],
);

export const campaignsRelations = relations(campaigns, ({ one }) => ({
  organization: one(organizations, { fields: [campaigns.organizationId], references: [organizations.id] }),
}));

// ---------- gifts and Stripe events (Phase 4) ----------
export const giftStatuses = ["pending", "succeeded", "failed", "expired", "refunded", "voided"] as const;
export const giftSources = ["online", "offline", "imported"] as const;
export const giftMethods = ["cash", "cheque", "zelle", "bank_transfer", "other"] as const;

// One table for every gift: online, offline and imported (SDS 5.1). A gift is never deleted:
// voiding sets voided_at and void_reason. All money is integer cents (SDS D-06).
export const gifts = pgTable(
  "gifts",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    // Empty until the donor is known (an online gift gets its donor when the webhook confirms payment).
    donorId: uuid("donor_id").references(() => donors.id),
    campaignId: uuid("campaign_id").references(() => campaigns.id),
    // The gift itself: what the organisation is meant to receive, before fees.
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("usd"),
    status: text("status", { enum: giftStatuses }).notNull().default("pending"),
    source: text("source", { enum: giftSources }).notNull(),
    // Offline gifts only.
    method: text("method", { enum: giftMethods }),
    receivedOn: date("received_on"),
    note: text("note"),
    // Online gifts only. charge_cents is what the donor pays (more than amount_cents if they cover fees).
    coverFees: boolean("cover_fees").notNull().default(false),
    chargeCents: integer("charge_cents"),
    feePlatformCents: integer("fee_platform_cents").notNull().default(0),
    // Estimate at checkout, replaced by the real Stripe fee when the webhook confirms payment.
    feeProcessingCents: integer("fee_processing_cents").notNull().default(0),
    feeProcessingFinal: boolean("fee_processing_final").notNull().default(false),
    stripeCheckoutSession: text("stripe_checkout_session").unique(),
    stripePaymentIntent: text("stripe_payment_intent").unique(),
    stripeInvoice: text("stripe_invoice").unique(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidReason: text("void_reason"),
    // Set on gifts created by a CSV import (source = imported), so the import can be undone (Phase 6).
    importId: uuid("import_id"),
    // Set on gifts that are one payment of a recurring gift (Phase 7).
    subscriptionId: uuid("subscription_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("gifts_org_created_idx").on(t.organizationId, t.createdAt),
    index("gifts_org_donor_idx").on(t.organizationId, t.donorId),
    index("gifts_org_campaign_idx").on(t.organizationId, t.campaignId),
    index("gifts_org_import_idx").on(t.organizationId, t.importId),
    index("gifts_org_subscription_idx").on(t.organizationId, t.subscriptionId),
    check("gifts_amount_positive", sql`${t.amountCents} > 0`),
    check("gifts_fees_not_negative", sql`${t.feePlatformCents} >= 0 and ${t.feeProcessingCents} >= 0`),
  ],
);

// Every Stripe event we have handled. The unique event_id is what makes webhooks safe to repeat
// (SDS 6.4). Not tenant data, so no organization_id and no row-level security.
export const stripeEvents = pgTable("stripe_events", {
  id: id(),
  eventId: text("event_id").notNull().unique(),
  type: text("type").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  // Why an event was acknowledged without changing anything (unknown gift, unsupported type ...).
  note: text("note"),
});

export const giftsRelations = relations(gifts, ({ one }) => ({
  organization: one(organizations, { fields: [gifts.organizationId], references: [organizations.id] }),
  donor: one(donors, { fields: [gifts.donorId], references: [donors.id] }),
  campaign: one(campaigns, { fields: [gifts.campaignId], references: [campaigns.id] }),
}));

// ---------- audit, receipts and jobs (Phase 5) ----------

// Who did what, when, to which record (FR-067, FR-068). Append-only: the app's database role may
// INSERT and SELECT but not UPDATE or DELETE (migration 0010), so history cannot be rewritten by a bug.
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    // Null when the system did it (a webhook, a background job).
    actorUserId: uuid("actor_user_id").references(() => users.id),
    action: text("action").notNull(), // for example "gift.voided"; the list is in src/server/audit
    entityType: text("entity_type").notNull(), // "gift", "campaign", "user", "receipt" ...
    entityId: uuid("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_org_created_idx").on(t.organizationId, t.createdAt),
    index("audit_org_entity_idx").on(t.organizationId, t.entityType, t.entityId),
  ],
);

export const receiptEmailStatuses = ["pending", "sent", "failed", "no_email"] as const;

// A receipt is never edited. A correction adds a row with the same number and version + 1, and the
// earlier version stays (FR-041). The donor and organisation details are copied in (content), so an old
// receipt keeps showing what was true when it was issued.
export const receipts = pgTable(
  "receipts",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    giftId: uuid("gift_id").notNull().references(() => gifts.id),
    number: integer("number").notNull(), // sequential per organisation, never reused
    version: integer("version").notNull().default(1),
    content: jsonb("content").notNull(),
    issuedBy: uuid("issued_by").references(() => users.id), // null = issued automatically
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    emailStatus: text("email_status", { enum: receiptEmailStatuses }).notNull().default("pending"),
    emailSentAt: timestamp("email_sent_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("receipts_org_number_version_uniq").on(t.organizationId, t.number, t.version),
    index("receipts_org_gift_idx").on(t.organizationId, t.giftId),
    check("receipts_version_positive", sql`${t.version} >= 1`),
  ],
);

// One row per organisation: the last receipt number handed out. Updated with a single atomic statement
// (see src/server/receipts/numbering.ts), so two receipts issued at once never get the same number.
export const receiptCounters = pgTable("receipt_counters", {
  organizationId: uuid("organization_id").primaryKey().references(() => organizations.id),
  lastNumber: integer("last_number").notNull().default(0),
});

export const jobStatuses = ["pending", "running", "done", "failed"] as const;

// Work to do later (SDS 10.1): send a receipt, retry a failed email. Not tenant data (it holds ids only),
// so no row-level security. The worker route takes due jobs with FOR UPDATE SKIP LOCKED.
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    organizationId: uuid("organization_id").references(() => organizations.id),
    type: text("type").notNull(), // for example "issue_receipt"
    payload: jsonb("payload").notNull().default({}),
    // Makes "enqueue" safe to call twice for the same thing: the second call is ignored.
    dedupeKey: text("dedupe_key").unique(),
    status: text("status", { enum: jobStatuses }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("jobs_due_idx").on(t.status, t.runAt)],
);

// ---------- CSV imports and reports (Phase 6) ----------
export const importKinds = ["donors", "gifts"] as const;
export const importStatuses = ["previewed", "running", "completed", "failed", "undone"] as const;

// One row per uploaded file. The file itself is never kept: only the counts, the column mapping and the
// first row errors, so the person can see what happened and fix their file (FR-import).
export const imports = pgTable(
  "imports",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    createdBy: uuid("created_by").references(() => users.id),
    kind: text("kind", { enum: importKinds }).notNull(),
    filename: text("filename").notNull(),
    status: text("status", { enum: importStatuses }).notNull().default("previewed"),
    // { "<csv column>": "<syn field>" } chosen by the user on the mapping screen.
    mapping: jsonb("mapping"),
    totalRows: integer("total_rows").notNull().default(0),
    createdCount: integer("created_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    // At most the first 100 problems: [{ row: 12, field: "amount", message: "..." }]. Never the full row.
    errors: jsonb("errors"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
  },
  (t) => [index("imports_org_created_idx").on(t.organizationId, t.createdAt)],
);

// ---------- Recurring gifts, API keys and custom domains (Phase 7) ----------
export const subscriptionIntervals = ["month", "year"] as const;
export const subscriptionStatuses = ["active", "past_due", "canceled"] as const;

// A donor's monthly or yearly gift, mirrored from Stripe by webhooks. Each payment is an ordinary gift row
// with subscription_id set; this row only says what the donor agreed to and whether it is still going.
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    donorId: uuid("donor_id").references(() => donors.id),
    campaignId: uuid("campaign_id").references(() => campaigns.id),
    stripeSubscriptionId: text("stripe_subscription_id").notNull().unique(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    amountCents: integer("amount_cents").notNull(),
    interval: text("interval", { enum: subscriptionIntervals }).notNull(),
    // Chosen at sign-up and fixed after that: the charged amount already includes the fees.
    coverFees: boolean("cover_fees").notNull().default(false),
    status: text("status", { enum: subscriptionStatuses }).notNull().default("active"),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    canceledAt: timestamp("canceled_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("subscriptions_org_status_idx").on(t.organizationId, t.status),
    index("subscriptions_org_donor_idx").on(t.organizationId, t.donorId),
  ],
);

export const apiKeyScopes = ["donors:read", "donors:write", "gifts:read"] as const;

// Only the SHA-256 hash of a key is stored. The key itself is shown once, when it is created.
export const apiKeys = pgTable(
  "api_keys",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    createdBy: uuid("created_by").references(() => users.id),
    name: text("name").notNull(),
    // The first characters of the key (for example "syn_live_ab12"), so a person can tell keys apart. Not secret.
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("api_keys_org_idx").on(t.organizationId)],
);

// One custom domain per organisation. A host is served only after verified_at is set (a TXT record proves ownership).
export const customDomains = pgTable("custom_domains", {
  id: id(),
  organizationId: uuid("organization_id").notNull().unique().references(() => organizations.id),
  hostname: text("hostname").notNull().unique(),
  verificationToken: text("verification_token").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [check("custom_domains_hostname_lower", sql`${t.hostname} = lower(${t.hostname})`)]);

// ---------- messaging and events (Phase 8) ----------
export const messageChannels = ["email", "sms"] as const;
export const batchStatuses = ["queued", "sending", "done", "failed"] as const;
export const recipientStatuses = ["pending", "sent", "failed", "skipped", "simulated"] as const;
export const eventStatuses = ["draft", "published", "cancelled"] as const;
export const registrationStatuses = ["registered", "cancelled"] as const;

export const messageTemplates = pgTable(
  "message_templates",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    name: text("name").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("message_templates_org_lower_name_uniq").on(t.organizationId, sql`lower(${t.name})`)],
);

// One send of one message to one audience. subject and body are a COPY taken at send time, so editing
// or deleting the template later never changes what the history says was sent.
export const messageBatches = pgTable(
  "message_batches",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    templateId: uuid("template_id").references(() => messageTemplates.id),
    channel: text("channel", { enum: messageChannels }).notNull().default("email"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    // The filter the sender chose, for the history screen: { all: true } | { tag, campaignId, givenInLastDays }
    audience: jsonb("audience").notNull().default({}),
    status: text("status", { enum: batchStatuses }).notNull().default("queued"),
    recipientCount: integer("recipient_count").notNull().default(0),
    sentCount: integer("sent_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("message_batches_org_created_idx").on(t.organizationId, t.createdAt)],
);

// One row per person per batch. The unique pair makes "send twice" impossible to record twice.
export const messageRecipients = pgTable(
  "message_recipients",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    batchId: uuid("batch_id").notNull().references(() => messageBatches.id),
    donorId: uuid("donor_id").notNull().references(() => donors.id),
    // The address (or number) at the time of sending.
    address: text("address").notNull(),
    status: text("status", { enum: recipientStatuses }).notNull().default("pending"),
    // A short reason for failed or skipped ("no longer consents", "SMTP refused"). Never a stack trace.
    detail: text("detail"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("message_recipients_batch_donor_uniq").on(t.batchId, t.donorId),
    index("message_recipients_batch_status_idx").on(t.batchId, t.status),
  ],
);

// The secret behind an unsubscribe link. Only the SHA-256 hash is stored; the raw token exists only in the email.
export const unsubscribeTokens = pgTable(
  "unsubscribe_tokens",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    donorId: uuid("donor_id").notNull().references(() => donors.id),
    tokenHash: text("token_hash").notNull().unique(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("unsubscribe_tokens_donor_idx").on(t.donorId)],
);

export const events = pgTable(
  "events",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    // Unique across the whole system: it is the public address /e/<slug>.
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    location: text("location").notNull().default(""),
    // Null means no limit. Counts registered seats including each registration's guests.
    capacity: integer("capacity"),
    status: text("status", { enum: eventStatuses }).notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("events_org_starts_idx").on(t.organizationId, t.startsAt),
    check("events_capacity_positive", sql`${t.capacity} is null or ${t.capacity} > 0`),
  ],
);

export const eventRegistrations = pgTable(
  "event_registrations",
  {
    id: id(),
    organizationId: uuid("organization_id").notNull().references(() => organizations.id),
    eventId: uuid("event_id").notNull().references(() => events.id),
    name: text("name").notNull(),
    email: text("email").notNull(),
    // The person plus the people they bring: 1 to 5 seats.
    guests: integer("guests").notNull().default(1),
    // Only the hash of the ticket token is stored. The raw token is in the ticket link and the QR code.
    ticketTokenHash: text("ticket_token_hash").notNull().unique(),
    status: text("status", { enum: registrationStatuses }).notNull().default("registered"),
    checkedInAt: timestamp("checked_in_at", { withTimezone: true }),
    checkedInBy: uuid("checked_in_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    // The same email cannot hold two live registrations for one event.
    uniqueIndex("event_registrations_event_email_uniq").on(t.eventId, sql`lower(${t.email})`).where(sql`${t.status} = 'registered'`),
    index("event_registrations_org_event_idx").on(t.organizationId, t.eventId),
    check("event_registrations_guests_range", sql`${t.guests} between 1 and 5`),
  ],
);
