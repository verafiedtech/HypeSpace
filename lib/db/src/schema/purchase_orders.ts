import { pgTable, text, serial, timestamp, integer, numeric, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";
import { suppliersTable } from "./suppliers";
import { stockItemsTable } from "./stock_items";
import { usersTable } from "./users";

/**
 * What needs ordering from one supplier.
 *
 * A draft is built by the product, not by a person: when an item falls to its
 * reorder point, it is added to that supplier's open draft, creating one if
 * there is none. So a practice that never opens this screen still has a list
 * waiting when it does.
 */
export const purchaseOrdersTable = pgTable("purchase_orders", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  supplierId: integer("supplier_id").references(() => suppliersTable.id),
  // draft: being filled by the reorder rule. placed: sent to the supplier.
  // received: everything arrived and was booked in. cancelled: abandoned.
  status: text("status").notNull().default("draft"),
  placedAt: timestamp("placed_at", { withTimezone: true }),
  placedByUserId: integer("placed_by_user_id").references(() => usersTable.id),
  receivedAt: timestamp("received_at", { withTimezone: true }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const purchaseOrderLinesTable = pgTable("purchase_order_lines", {
  id: serial("id").primaryKey(),
  purchaseOrderId: integer("purchase_order_id").notNull().references(() => purchaseOrdersTable.id, { onDelete: "cascade" }),
  itemId: integer("item_id").notNull().references(() => stockItemsTable.id),
  quantityOrdered: integer("quantity_ordered").notNull(),
  quantityReceived: integer("quantity_received").notNull().default(0),
  // The price at the time of ordering: the item's cost may change later, and
  // what this order cost should not change with it.
  unitCost: numeric("unit_cost", { precision: 10, scale: 2 }).notNull().default("0"),
}, (table) => [
  // One line per item per order, so topping up an existing draft raises the
  // quantity rather than adding the item twice.
  unique("purchase_order_lines_order_item_unique").on(table.purchaseOrderId, table.itemId),
]);

export const insertPurchaseOrderSchema = createInsertSchema(purchaseOrdersTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertPurchaseOrder = z.infer<typeof insertPurchaseOrderSchema>;
export type PurchaseOrder = typeof purchaseOrdersTable.$inferSelect;
export type PurchaseOrderLine = typeof purchaseOrderLinesTable.$inferSelect;

export const PO_STATUSES = ["draft", "placed", "received", "cancelled"] as const;
