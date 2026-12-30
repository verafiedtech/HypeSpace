import { pgTable, text, serial, timestamp, integer, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";
import { contactsTable } from "./contacts";

/**
 * Whether a contact may be messaged on a channel, and why we believe so.
 * One row per contact and channel, holding the current state; `source` and
 * the timestamps are the evidence a complaint would be answered with.
 *
 * status: subscribed | unsubscribed | pending
 * source: rsvp_opt_in | import | manual | unsubscribe_link | admin
 *
 * Absence of a row is not consent to bulk mail: the send paths treat only
 * "unsubscribed" as a hard block, and event mail about an event the person
 * signed up for is transactional, but a marketing module must require an
 * explicit "subscribed" row.
 */
export const consentsTable = pgTable("consents", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  contactId: integer("contact_id").notNull().references(() => contactsTable.id),
  channel: text("channel").notNull().default("email"),
  status: text("status").notNull().default("subscribed"),
  source: text("source").notNull().default("manual"),
  subscribedAt: timestamp("subscribed_at", { withTimezone: true }),
  unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  unique("consents_contact_channel_unique").on(table.contactId, table.channel),
]);

export const insertConsentSchema = createInsertSchema(consentsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertConsent = z.infer<typeof insertConsentSchema>;
export type Consent = typeof consentsTable.$inferSelect;
