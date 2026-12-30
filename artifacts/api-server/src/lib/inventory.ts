import {
  db,
  purchaseOrdersTable,
  purchaseOrderLinesTable,
  stockItemsTable,
  stockMovementsTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

/**
 * The rules that make the inventory module worth having: a count that cannot
 * drift from its history, and an order that builds itself.
 */

export interface MovementRequest {
  orgId: number;
  itemId: number;
  userId: number | null;
  type: "use" | "receive" | "adjust" | "waste";
  /** For use, receive and waste: how many, always positive. */
  quantity?: number;
  /** For adjust: what the bin actually holds now. */
  countedQuantity?: number;
  note?: string | null;
}

export interface MovementResult {
  item: typeof stockItemsTable.$inferSelect;
  movement: typeof stockMovementsTable.$inferSelect;
  /** Set when this movement put the item on an order. */
  reorder: { purchaseOrderId: number; quantityOrdered: number } | null;
}

/**
 * How many to order to fill a bin back up. A max is the level to restore to;
 * without one, twice the reorder point is a defensible default and at least
 * one unit always gets ordered.
 */
export function reorderQuantity(item: { quantityOnHand: number; minQuantity: number; maxQuantity: number | null }): number {
  const target = item.maxQuantity ?? Math.max(item.minQuantity * 2, item.minQuantity + 1);
  return Math.max(1, target - item.quantityOnHand);
}

export function needsReorder(item: { quantityOnHand: number; minQuantity: number }): boolean {
  return item.quantityOnHand <= item.minQuantity;
}

/**
 * Applies one change to a bin, writes its history row, and puts the item on
 * an order if that took it to its reorder point.
 *
 * All of it in one transaction, with the item row locked: two people counting
 * the same bin at once must not end up with a balance that matches neither of
 * their movements.
 */
export async function recordMovement(req: MovementRequest): Promise<MovementResult | { error: string }> {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(stockItemsTable)
      .where(and(eq(stockItemsTable.id, req.itemId), eq(stockItemsTable.organizationId, req.orgId)))
      .for("update")
      .limit(1);
    if (!item) return { error: "NOT_FOUND" };
    if (item.archivedAt) return { error: "ARCHIVED" };

    let change: number;
    if (req.type === "adjust") {
      if (req.countedQuantity === undefined) return { error: "COUNT_REQUIRED" };
      change = req.countedQuantity - item.quantityOnHand;
    } else {
      const qty = req.quantity ?? 0;
      if (qty <= 0) return { error: "QUANTITY_REQUIRED" };
      change = req.type === "receive" ? qty : -qty;
    }

    const newBalance = item.quantityOnHand + change;
    // A bin cannot hold less than nothing. Someone taking more than the system
    // thinks is there means the count was wrong, which is what adjust is for —
    // guessing a negative balance would hide it.
    if (newBalance < 0) return { error: "INSUFFICIENT_STOCK" };

    const [updated] = await tx
      .update(stockItemsTable)
      .set({ quantityOnHand: newBalance })
      .where(eq(stockItemsTable.id, item.id))
      .returning();

    const [movement] = await tx
      .insert(stockMovementsTable)
      .values({
        organizationId: req.orgId,
        itemId: item.id,
        userId: req.userId,
        type: req.type,
        quantityChange: change,
        newBalance,
        note: req.note ?? null,
      })
      .returning();

    let reorder: MovementResult["reorder"] = null;
    // Only a supplier the item is actually bought from can be ordered from,
    // and a delivery arriving should not trigger an order for the same thing.
    if (updated.supplierId && req.type !== "receive" && needsReorder(updated)) {
      reorder = await addToDraftOrder(tx, req.orgId, updated);
    }

    return { item: updated, movement, reorder };
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Puts an item on its supplier's open draft order, opening one if there is
 * none. The line is set to what is needed now rather than added to, so an
 * item dipping below its point three times in a week is ordered once.
 */
export async function addToDraftOrder(
  tx: Tx,
  orgId: number,
  item: typeof stockItemsTable.$inferSelect,
): Promise<{ purchaseOrderId: number; quantityOrdered: number }> {
  const [existing] = await tx
    .select({ id: purchaseOrdersTable.id })
    .from(purchaseOrdersTable)
    .where(and(
      eq(purchaseOrdersTable.organizationId, orgId),
      eq(purchaseOrdersTable.supplierId, item.supplierId!),
      eq(purchaseOrdersTable.status, "draft"),
    ))
    .limit(1);

  let purchaseOrderId = existing?.id;
  if (!purchaseOrderId) {
    const [created] = await tx
      .insert(purchaseOrdersTable)
      .values({ organizationId: orgId, supplierId: item.supplierId!, status: "draft" })
      .returning({ id: purchaseOrdersTable.id });
    purchaseOrderId = created.id;
  }

  const quantityOrdered = reorderQuantity(item);
  await tx
    .insert(purchaseOrderLinesTable)
    .values({ purchaseOrderId, itemId: item.id, quantityOrdered, unitCost: item.cost })
    .onConflictDoUpdate({
      target: [purchaseOrderLinesTable.purchaseOrderId, purchaseOrderLinesTable.itemId],
      set: { quantityOrdered, unitCost: item.cost },
    });

  return { purchaseOrderId, quantityOrdered };
}

/**
 * Puts an item on an order if it is already at or below its reorder point.
 *
 * The movement path covers stock going down. This covers the other two ways
 * an item ends up needing ordering without anyone taking anything: it was
 * added to the system already low, or its reorder point was raised above what
 * is on the shelf. Without this, such an item is low forever and never
 * appears on an order — which is exactly the thing the module promises not to
 * let happen.
 */
export async function reviewReorder(
  orgId: number,
  item: typeof stockItemsTable.$inferSelect,
): Promise<{ purchaseOrderId: number; quantityOrdered: number } | null> {
  if (!item.supplierId || item.archivedAt || !needsReorder(item)) return null;
  return db.transaction((tx) => addToDraftOrder(tx, orgId, item));
}

/** The money an order is worth, from its own lines' prices. */
export async function orderTotal(purchaseOrderId: number): Promise<number> {
  const [row] = await db
    .select({
      total: sql<string>`coalesce(sum(${purchaseOrderLinesTable.quantityOrdered} * ${purchaseOrderLinesTable.unitCost}), 0)::text`,
    })
    .from(purchaseOrderLinesTable)
    .where(eq(purchaseOrderLinesTable.purchaseOrderId, purchaseOrderId));
  return Number(row?.total ?? 0);
}
