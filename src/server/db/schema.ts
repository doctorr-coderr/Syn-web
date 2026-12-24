import { relations, sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("donors_org_email_idx").on(t.organizationId, t.email),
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
