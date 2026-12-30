import { pgTable, text, serial, timestamp, integer, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sql } from "drizzle-orm";
import { organizationsTable } from "./organizations";
import { companiesTable } from "./companies";

/**
 * One record per person an organization deals with, shared by every module.
 * A guest row still belongs to a single event; its contact is the person
 * behind it, so someone who attends five events has one history and one
 * subscription state rather than five.
 *
 * Email is the identity, stored lower-cased and unique within the org.
 */
export const contactsTable = pgTable("contacts", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  companyId: integer("company_id").references(() => companiesTable.id),
  email: text("email").notNull(),
  name: text("name").notNull(),
  phone: text("phone"),
  specialty: text("specialty"),
  title: text("title"),
  tags: text("tags").array().notNull().default(sql`ARRAY[]::text[]`),
  notes: text("notes"),
  // Identifies the person in an unsubscribe link, so the link carries no email
  // address and cannot be guessed from a contact id.
  unsubscribeToken: text("unsubscribe_token").notNull().default(sql`md5(random()::text || clock_timestamp()::text)`),
  // When any module last recorded something for this person.
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  unique("contacts_org_email_unique").on(table.organizationId, table.email),
  uniqueIndex("contacts_unsubscribe_token_idx").on(table.unsubscribeToken),
]);

export const insertContactSchema = createInsertSchema(contactsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertContact = z.infer<typeof insertContactSchema>;
export type Contact = typeof contactsTable.$inferSelect;
