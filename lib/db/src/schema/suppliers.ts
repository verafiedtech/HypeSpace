import { pgTable, text, serial, timestamp, integer, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";
import { companiesTable } from "./companies";
import { contactsTable } from "./contacts";

/**
 * A company this organization buys from.
 *
 * The same shape as a referral source: the business is a row in the shared
 * companies table and the rep is a shared contact, so a supplier's rep who
 * also gets invited to a study club is one person, not two records. This row
 * is only what buying from them adds — the account number and how to reorder.
 */
export const suppliersTable = pgTable("suppliers", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  companyId: integer("company_id").notNull().references(() => companiesTable.id),
  // The rep, as a shared contact rather than a name typed in again here.
  repContactId: integer("rep_contact_id").references(() => contactsTable.id),
  accountNumber: text("account_number"),
  // Where staff go to place the order. Stored per supplier because every
  // distributor's portal is different and none of them have an API worth
  // depending on.
  orderUrl: text("order_url"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  unique("suppliers_org_company_unique").on(table.organizationId, table.companyId),
]);

export const insertSupplierSchema = createInsertSchema(suppliersTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertSupplier = z.infer<typeof insertSupplierSchema>;
export type Supplier = typeof suppliersTable.$inferSelect;
