import { Router, type IRouter } from "express";
import {
  db,
  activityTable,
  companiesTable,
  purchaseOrdersTable,
  purchaseOrderLinesTable,
  stockItemsTable,
  suppliersTable,
  usersTable,
} from "@workspace/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { recordMovement } from "../lib/inventory";

const router: IRouter = Router();

/**
 * Orders: the drafts the reorder rule builds, placing them, and booking in
 * what arrives. Receiving an order moves stock through the same path a hand
 * count does, so the history stays in one place.
 */

const orgIdOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);
const idOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);

router.get("/organizations/:orgId/purchase-orders", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const status = req.query.status as string | undefined;

  const filters = [eq(purchaseOrdersTable.organizationId, orgId)];
  if (status) filters.push(eq(purchaseOrdersTable.status, status));

  const orders = await db
    .select({
      id: purchaseOrdersTable.id,
      supplierId: purchaseOrdersTable.supplierId,
      supplierName: companiesTable.name,
      orderUrl: suppliersTable.orderUrl,
      accountNumber: suppliersTable.accountNumber,
      status: purchaseOrdersTable.status,
      placedAt: purchaseOrdersTable.placedAt,
      receivedAt: purchaseOrdersTable.receivedAt,
      placedByName: usersTable.name,
      createdAt: purchaseOrdersTable.createdAt,
    })
    .from(purchaseOrdersTable)
    .leftJoin(suppliersTable, eq(suppliersTable.id, purchaseOrdersTable.supplierId))
    .leftJoin(companiesTable, eq(companiesTable.id, suppliersTable.companyId))
    .leftJoin(usersTable, eq(usersTable.id, purchaseOrdersTable.placedByUserId))
    .where(and(...filters))
    .orderBy(desc(purchaseOrdersTable.createdAt))
    .limit(200);

  const ids = orders.map((o) => o.id);
  const totals = new Map<number, { lines: number; total: number }>();
  if (ids.length > 0) {
    const rows = await db
      .select({
        purchaseOrderId: purchaseOrderLinesTable.purchaseOrderId,
        lines: sql<number>`count(*)::int`,
        total: sql<string>`coalesce(sum(${purchaseOrderLinesTable.quantityOrdered} * ${purchaseOrderLinesTable.unitCost}), 0)::text`,
      })
      .from(purchaseOrderLinesTable)
      .where(inArray(purchaseOrderLinesTable.purchaseOrderId, ids))
      .groupBy(purchaseOrderLinesTable.purchaseOrderId);
    for (const r of rows) totals.set(r.purchaseOrderId, { lines: r.lines, total: Number(r.total) });
  }

  res.json({
    orders: orders.map((o) => ({
      ...o,
      placedAt: o.placedAt ? o.placedAt.toISOString() : null,
      receivedAt: o.receivedAt ? o.receivedAt.toISOString() : null,
      createdAt: o.createdAt.toISOString(),
      lineCount: totals.get(o.id)?.lines ?? 0,
      total: totals.get(o.id)?.total ?? 0,
    })),
  });
});

router.get("/organizations/:orgId/purchase-orders/:id", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);

  const [order] = await db
    .select({
      id: purchaseOrdersTable.id,
      supplierId: purchaseOrdersTable.supplierId,
      supplierName: companiesTable.name,
      orderUrl: suppliersTable.orderUrl,
      accountNumber: suppliersTable.accountNumber,
      status: purchaseOrdersTable.status,
      notes: purchaseOrdersTable.notes,
      placedAt: purchaseOrdersTable.placedAt,
      receivedAt: purchaseOrdersTable.receivedAt,
      createdAt: purchaseOrdersTable.createdAt,
    })
    .from(purchaseOrdersTable)
    .leftJoin(suppliersTable, eq(suppliersTable.id, purchaseOrdersTable.supplierId))
    .leftJoin(companiesTable, eq(companiesTable.id, suppliersTable.companyId))
    .where(and(eq(purchaseOrdersTable.id, id), eq(purchaseOrdersTable.organizationId, orgId)))
    .limit(1);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }

  const lines = await db
    .select({
      id: purchaseOrderLinesTable.id,
      itemId: purchaseOrderLinesTable.itemId,
      name: stockItemsTable.name,
      binNumber: stockItemsTable.binNumber,
      supplierSku: stockItemsTable.supplierSku,
      unit: stockItemsTable.unit,
      quantityOnHand: stockItemsTable.quantityOnHand,
      quantityOrdered: purchaseOrderLinesTable.quantityOrdered,
      quantityReceived: purchaseOrderLinesTable.quantityReceived,
      unitCost: purchaseOrderLinesTable.unitCost,
    })
    .from(purchaseOrderLinesTable)
    .innerJoin(stockItemsTable, eq(stockItemsTable.id, purchaseOrderLinesTable.itemId))
    .where(eq(purchaseOrderLinesTable.purchaseOrderId, id))
    .orderBy(asc(stockItemsTable.binNumber));

  res.json({
    ...order,
    placedAt: order.placedAt ? order.placedAt.toISOString() : null,
    receivedAt: order.receivedAt ? order.receivedAt.toISOString() : null,
    createdAt: order.createdAt.toISOString(),
    lines: lines.map((l) => ({ ...l, unitCost: Number(l.unitCost) })),
    total: lines.reduce((sum, l) => sum + l.quantityOrdered * Number(l.unitCost), 0),
  });
});

const lineSchema = z.object({
  itemId: z.number().int().positive(),
  quantityOrdered: z.number().int().min(0),
});

/** Add an item to a draft, or change how many of it to order. 0 removes it. */
router.put("/organizations/:orgId/purchase-orders/:id/lines", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);
  const parsed = lineSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [order] = await db
    .select({ id: purchaseOrdersTable.id, status: purchaseOrdersTable.status })
    .from(purchaseOrdersTable)
    .where(and(eq(purchaseOrdersTable.id, id), eq(purchaseOrdersTable.organizationId, orgId)))
    .limit(1);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (order.status !== "draft") {
    res.status(409).json({ error: "NOT_A_DRAFT", message: "Only a draft order can be changed" });
    return;
  }

  const [item] = await db
    .select({ id: stockItemsTable.id, cost: stockItemsTable.cost })
    .from(stockItemsTable)
    .where(and(eq(stockItemsTable.id, parsed.data.itemId), eq(stockItemsTable.organizationId, orgId)))
    .limit(1);
  if (!item) {
    res.status(404).json({ error: "Item not found" });
    return;
  }

  if (parsed.data.quantityOrdered === 0) {
    await db
      .delete(purchaseOrderLinesTable)
      .where(and(eq(purchaseOrderLinesTable.purchaseOrderId, id), eq(purchaseOrderLinesTable.itemId, item.id)));
    res.status(204).send();
    return;
  }

  const [line] = await db
    .insert(purchaseOrderLinesTable)
    .values({ purchaseOrderId: id, itemId: item.id, quantityOrdered: parsed.data.quantityOrdered, unitCost: item.cost })
    .onConflictDoUpdate({
      target: [purchaseOrderLinesTable.purchaseOrderId, purchaseOrderLinesTable.itemId],
      set: { quantityOrdered: parsed.data.quantityOrdered },
    })
    .returning();
  res.json({ ...line, unitCost: Number(line.unitCost) });
});

/** Mark a draft as sent to the supplier. */
router.post("/organizations/:orgId/purchase-orders/:id/place", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);
  const userId = req.session?.userId ?? null;

  const [order] = await db
    .select({ id: purchaseOrdersTable.id, status: purchaseOrdersTable.status, supplierId: purchaseOrdersTable.supplierId })
    .from(purchaseOrdersTable)
    .where(and(eq(purchaseOrdersTable.id, id), eq(purchaseOrdersTable.organizationId, orgId)))
    .limit(1);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (order.status !== "draft") {
    res.status(409).json({ error: "NOT_A_DRAFT", message: "This order has already been placed" });
    return;
  }

  const [{ lines }] = await db
    .select({ lines: sql<number>`count(*)::int` })
    .from(purchaseOrderLinesTable)
    .where(eq(purchaseOrderLinesTable.purchaseOrderId, id));
  if (lines === 0) {
    res.status(409).json({ error: "EMPTY_ORDER", message: "There is nothing on this order" });
    return;
  }

  const [updated] = await db
    .update(purchaseOrdersTable)
    .set({ status: "placed", placedAt: new Date(), placedByUserId: userId })
    .where(eq(purchaseOrdersTable.id, id))
    .returning();

  await db.insert(activityTable).values({
    organizationId: orgId,
    type: "order_placed",
    title: `Order placed with ${order.supplierId ? "a supplier" : "no supplier"}`,
    description: `${lines} ${lines === 1 ? "item" : "items"}`,
  });

  res.json({ ...updated, placedAt: updated.placedAt?.toISOString() ?? null });
});

const receiveSchema = z.object({
  lines: z.array(z.object({ itemId: z.number().int().positive(), quantityReceived: z.number().int().min(0) })).min(1),
});

/**
 * Book in a delivery. Each line's stock goes up through the same movement
 * path a hand count uses, so the bin's history shows the delivery.
 */
router.post("/organizations/:orgId/purchase-orders/:id/receive", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);
  const userId = req.session?.userId ?? null;
  const parsed = receiveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [order] = await db
    .select({ id: purchaseOrdersTable.id, status: purchaseOrdersTable.status })
    .from(purchaseOrdersTable)
    .where(and(eq(purchaseOrdersTable.id, id), eq(purchaseOrdersTable.organizationId, orgId)))
    .limit(1);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }
  if (order.status !== "placed") {
    res.status(409).json({ error: "NOT_PLACED", message: "Only a placed order can be received" });
    return;
  }

  const existing = await db
    .select({ itemId: purchaseOrderLinesTable.itemId, quantityOrdered: purchaseOrderLinesTable.quantityOrdered })
    .from(purchaseOrderLinesTable)
    .where(eq(purchaseOrderLinesTable.purchaseOrderId, id));
  const onOrder = new Map(existing.map((l) => [l.itemId, l.quantityOrdered]));

  for (const line of parsed.data.lines) {
    if (!onOrder.has(line.itemId)) {
      res.status(400).json({ error: "NOT_ON_ORDER", message: "An item in that delivery is not on this order" });
      return;
    }
  }

  const received: { itemId: number; quantityReceived: number }[] = [];
  for (const line of parsed.data.lines) {
    if (line.quantityReceived > 0) {
      const result = await recordMovement({
        orgId,
        itemId: line.itemId,
        userId,
        type: "receive",
        quantity: line.quantityReceived,
        note: `Received on order #${id}`,
      });
      if ("error" in result) {
        res.status(409).json({ error: result.error, message: "Could not book in part of that delivery" });
        return;
      }
    }
    await db
      .update(purchaseOrderLinesTable)
      .set({ quantityReceived: sql`${purchaseOrderLinesTable.quantityReceived} + ${line.quantityReceived}` })
      .where(and(eq(purchaseOrderLinesTable.purchaseOrderId, id), eq(purchaseOrderLinesTable.itemId, line.itemId)));
    received.push(line);
  }

  // Short deliveries happen; the order closes when every line is satisfied.
  const after = await db
    .select({ ordered: purchaseOrderLinesTable.quantityOrdered, got: purchaseOrderLinesTable.quantityReceived })
    .from(purchaseOrderLinesTable)
    .where(eq(purchaseOrderLinesTable.purchaseOrderId, id));
  const complete = after.every((l) => l.got >= l.ordered);

  // Only write when there is something to write: an update with no columns
  // is an error, and a short delivery changes nothing about the order itself.
  let status = "placed";
  let receivedAt: Date | null = null;
  if (complete) {
    const [updated] = await db
      .update(purchaseOrdersTable)
      .set({ status: "received", receivedAt: new Date() })
      .where(eq(purchaseOrdersTable.id, id))
      .returning();
    status = updated.status;
    receivedAt = updated.receivedAt;
  }

  res.json({
    status,
    complete,
    receivedAt: receivedAt ? receivedAt.toISOString() : null,
    lines: received,
  });
});

router.post("/organizations/:orgId/purchase-orders/:id/cancel", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);
  const [updated] = await db
    .update(purchaseOrdersTable)
    .set({ status: "cancelled" })
    .where(and(
      eq(purchaseOrdersTable.id, id),
      eq(purchaseOrdersTable.organizationId, orgId),
      inArray(purchaseOrdersTable.status, ["draft", "placed"]),
    ))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "No open order with that id" });
    return;
  }
  res.json({ status: updated.status });
});

export default router;
