import { pgTable, text, serial, timestamp, integer, numeric, date, unique, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";
import { suppliersTable } from "./suppliers";
import { stockLocationsTable } from "./stock_locations";

/**
 * One thing kept in stock, in one bin.
 *
 * The bin number is how staff refer to it — "we're out of 88" — so it is
 * unique within the organization and is what a scan resolves to.
 *
 * quantityOnHand is stored rather than summed from movements. The count has
 * to be right at the moment someone takes the last box, and a running total
 * recomputed from a growing table gets slower exactly as a practice uses the
 * product more. Every change goes through a movement row, so the history is
 * still complete.
 */
export const stockItemsTable = pgTable("stock_items", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  supplierId: integer("supplier_id").references(() => suppliersTable.id),
  locationId: integer("location_id").references(() => stockLocationsTable.id),
  binNumber: integer("bin_number").notNull(),
  name: text("name").notNull(),
  sku: text("sku"),
  supplierSku: text("supplier_sku"),
  barcode: text("barcode"),
  quantityOnHand: integer("quantity_on_hand").notNull().default(0),
  // Reorder point: at or below this, the item needs ordering.
  minQuantity: integer("min_quantity").notNull().default(0),
  // What a full bin holds, so an order can bring it back up to level.
  maxQuantity: integer("max_quantity"),
  unit: text("unit").notNull().default("each"),
  cost: numeric("cost", { precision: 10, scale: 2 }).notNull().default("0"),
  expiryDate: date("expiry_date"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  unique("stock_items_org_bin_unique").on(table.organizationId, table.binNumber),
  index("stock_items_org_supplier_idx").on(table.organizationId, table.supplierId),
]);

export const insertStockItemSchema = createInsertSchema(stockItemsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertStockItem = z.infer<typeof insertStockItemSchema>;
export type StockItem = typeof stockItemsTable.$inferSelect;
