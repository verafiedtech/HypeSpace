import { pgTable, text, serial, timestamp, integer, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";
import { stockItemsTable } from "./stock_items";
import { usersTable } from "./users";

/**
 * Every change to a bin's count, and who made it.
 *
 * newBalance is recorded alongside the change so the history reads correctly
 * even after a later correction: "took 1, 3 left" stays true whatever happens
 * next. It is what makes a disputed count answerable.
 */
export const stockMovementsTable = pgTable("stock_movements", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  itemId: integer("item_id").notNull().references(() => stockItemsTable.id),
  userId: integer("user_id").references(() => usersTable.id),
  // use: taken for a patient. receive: a delivery arrived. adjust: a recount.
  // waste: thrown away, expired or damaged.
  type: text("type").notNull(),
  quantityChange: integer("quantity_change").notNull(),
  newBalance: integer("new_balance").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("stock_movements_org_created_idx").on(table.organizationId, table.createdAt),
  index("stock_movements_item_idx").on(table.itemId),
]);

export const insertStockMovementSchema = createInsertSchema(stockMovementsTable).omit({ id: true, createdAt: true });
export type InsertStockMovement = z.infer<typeof insertStockMovementSchema>;
export type StockMovement = typeof stockMovementsTable.$inferSelect;

export const MOVEMENT_TYPES = ["use", "receive", "adjust", "waste"] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];
