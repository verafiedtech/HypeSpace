import { pgTable, text, serial, timestamp, integer, unique, doublePrecision } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";

/**
 * A practice, clinic or business an organization deals with. Platform core:
 * every module shares these, so the same practice is one record whether it was
 * first seen as an event guest's employer or entered by hand.
 */
export const companiesTable = pgTable("companies", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  name: text("name").notNull(),
  // Lower-cased, punctuation-stripped name, so "Smith Dental" and "Smith
  // Dental." are one company. Written by lib/contacts.ts, never by hand.
  normalizedName: text("normalized_name").notNull(),
  website: text("website"),
  phone: text("phone"),
  notes: text("notes"),
  // Where the business is. Platform core rather than referral-module data: an
  // event invitation list and a rep's day of calls both need the address.
  address: text("address"),
  city: text("city"),
  region: text("region"),
  postalCode: text("postal_code"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  // What kind of business it is, in the org's own words ("General dentist",
  // "Orthodontist"). Free text: every vertical names these differently.
  category: text("category"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  unique("companies_org_name_unique").on(table.organizationId, table.normalizedName),
]);

export const insertCompanySchema = createInsertSchema(companiesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertCompany = z.infer<typeof insertCompanySchema>;
export type Company = typeof companiesTable.$inferSelect;
