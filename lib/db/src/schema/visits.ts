import { pgTable, text, serial, timestamp, integer, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";
import { companiesTable } from "./companies";
import { contactsTable } from "./contacts";
import { usersTable } from "./users";

/**
 * One call on a referral source: a rep walked in, rang, or dropped something
 * off. The activity record the whole module is judged on.
 *
 * contactId is optional and points at the shared contact, so a visit to
 * Dr Ellis and an invitation to Dr Ellis land on the same person's history.
 */
export const visitsTable = pgTable("visits", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  companyId: integer("company_id").notNull().references(() => companiesTable.id),
  // Who at the practice was seen, when that is known.
  contactId: integer("contact_id").references(() => contactsTable.id),
  // The rep who made the visit.
  userId: integer("user_id").notNull().references(() => usersTable.id),
  kind: text("kind").notNull().default("drop_in"),
  outcome: text("outcome").notNull().default("met"),
  notes: text("notes"),
  // When the visit happened, which is not when the row was written: reps log
  // a day's calls in the evening.
  visitedAt: timestamp("visited_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("visits_org_visited_idx").on(table.organizationId, table.visitedAt),
  index("visits_company_idx").on(table.companyId),
  index("visits_contact_idx").on(table.contactId),
]);

export const insertVisitSchema = createInsertSchema(visitsTable).omit({ id: true, createdAt: true });
export type InsertVisit = z.infer<typeof insertVisitSchema>;
export type Visit = typeof visitsTable.$inferSelect;

export const VISIT_KINDS = ["drop_in", "scheduled", "call", "email", "lunch", "event"] as const;
export const VISIT_OUTCOMES = ["met", "left_materials", "not_available", "declined"] as const;
