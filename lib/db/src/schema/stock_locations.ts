import { pgTable, text, serial, timestamp, integer, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";

/**
 * A place stock is kept: an operatory, a sterilisation room, a store cupboard.
 *
 * Module-owned rather than platform core, because only the inventory module
 * has an opinion about it today. If another module ever needs the
 * organization's physical sites, this is the row to promote.
 */
export const stockLocationsTable = pgTable("stock_locations", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("stock_locations_org_name_unique").on(table.organizationId, table.name),
]);

export const insertStockLocationSchema = createInsertSchema(stockLocationsTable).omit({ id: true, createdAt: true });
export type InsertStockLocation = z.infer<typeof insertStockLocationSchema>;
export type StockLocation = typeof stockLocationsTable.$inferSelect;
