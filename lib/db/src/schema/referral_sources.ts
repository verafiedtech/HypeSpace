import { pgTable, text, serial, timestamp, integer, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";
import { companiesTable } from "./companies";
import { usersTable } from "./users";

/**
 * A company this organization tracks as a source of referrals, and the one
 * person who owns the relationship.
 *
 * The company itself lives in the shared companies table, so a practice that
 * first appeared as an event guest's employer becomes a referral source
 * without being typed in twice. This row is the referral module's own view of
 * it: whether it has started referring, and whose territory it is in.
 *
 * FlowAtlas kept "lead" and "account" as one leads table plus a separate
 * assignments table with a unique lead_id. One company has one owner and one
 * status, so both collapse into this row.
 */
export const referralSourcesTable = pgTable("referral_sources", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  companyId: integer("company_id").notNull().references(() => companiesTable.id),
  // prospect: identified, not yet referring. active: has referred.
  // dormant: referred before, nothing recently. lost: not pursuing.
  status: text("status").notNull().default("prospect"),
  // The rep who owns this relationship. Null means unassigned, which is a
  // real state worth reporting on, not a missing value.
  ownerUserId: integer("owner_user_id").references(() => usersTable.id),
  // Free-text territory label (a city, a postcode group, a named patch).
  // Deliberately not a table: territories get redrawn, and a string that the
  // org controls beats a taxonomy it has to maintain.
  territory: text("territory"),
  notes: text("notes"),
  // When this source first referred a patient, set by the referral route.
  firstReferredAt: timestamp("first_referred_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  // One row per company per org: the company record is the identity.
  unique("referral_sources_org_company_unique").on(table.organizationId, table.companyId),
]);

export const insertReferralSourceSchema = createInsertSchema(referralSourcesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertReferralSource = z.infer<typeof insertReferralSourceSchema>;
export type ReferralSource = typeof referralSourcesTable.$inferSelect;

export const REFERRAL_SOURCE_STATUSES = ["prospect", "active", "dormant", "lost"] as const;
export type ReferralSourceStatus = (typeof REFERRAL_SOURCE_STATUSES)[number];
