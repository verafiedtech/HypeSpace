import { pgTable, text, serial, timestamp, integer, numeric, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";
import { companiesTable } from "./companies";
import { usersTable } from "./users";

/**
 * What a referral source actually sent, by month.
 *
 * Monthly rather than per patient on purpose: practices report referrals as a
 * count and a production figure at month end, and a per-patient table would
 * invite storing patient identifiers this platform has no business holding.
 *
 * Money is numeric, not a float: it is summed and shown to the person paying.
 */
export const referralsTable = pgTable("referrals", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  companyId: integer("company_id").notNull().references(() => companiesTable.id),
  // The rep credited with the relationship for this month, kept per row so
  // past months keep their attribution when a territory is handed over.
  userId: integer("user_id").references(() => usersTable.id),
  // "YYYY-MM". A text month sorts and groups correctly and carries no
  // timezone, which a date in this position would.
  month: text("month").notNull(),
  patients: integer("patients").notNull().default(0),
  revenue: numeric("revenue", { precision: 12, scale: 2 }).notNull().default("0"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  // One figure per source per month: a second entry corrects the first.
  unique("referrals_org_company_month_unique").on(table.organizationId, table.companyId, table.month),
]);

export const insertReferralSchema = createInsertSchema(referralsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertReferral = z.infer<typeof insertReferralSchema>;
export type Referral = typeof referralsTable.$inferSelect;
