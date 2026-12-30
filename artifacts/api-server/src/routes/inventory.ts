import { Router, type IRouter } from "express";
import {
  db,
  activityTable,
  companiesTable,
  contactsTable,
  purchaseOrdersTable,
  purchaseOrderLinesTable,
  stockItemsTable,
  stockLocationsTable,
  stockMovementsTable,
  suppliersTable,
  usersTable,
  MOVEMENT_TYPES,
} from "@workspace/db";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { findOrCreateCompany } from "../lib/contacts";
import { recordMovement, needsReorder, reviewReorder } from "../lib/inventory";

const router: IRouter = Router();

/**
 * The inventory module: what is in each bin, who took it, and what needs
 * ordering. Suppliers are shared companies, exactly as referral sources are,
 * so a distributor's rep is one contact across the whole platform.
 */

const orgIdOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);
const idOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);

// ─── Suppliers ───────────────────────────────────────────────────────────

router.get("/organizations/:orgId/suppliers", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const rows = await db
    .select({
      id: suppliersTable.id,
      companyId: suppliersTable.companyId,
      name: companiesTable.name,
      phone: companiesTable.phone,
      website: companiesTable.website,
      accountNumber: suppliersTable.accountNumber,
      orderUrl: suppliersTable.orderUrl,
      repContactId: suppliersTable.repContactId,
      repName: contactsTable.name,
      repEmail: contactsTable.email,
    })
    .from(suppliersTable)
    .innerJoin(companiesTable, eq(companiesTable.id, suppliersTable.companyId))
    .leftJoin(contactsTable, eq(contactsTable.id, suppliersTable.repContactId))
    .where(eq(suppliersTable.organizationId, orgId))
    .orderBy(asc(companiesTable.name));

  const counts = await db
    .select({ supplierId: stockItemsTable.supplierId, items: sql<number>`count(*)::int` })
    .from(stockItemsTable)
    .where(and(eq(stockItemsTable.organizationId, orgId), isNull(stockItemsTable.archivedAt)))
    .groupBy(stockItemsTable.supplierId);
  const countMap = new Map(counts.map((c) => [c.supplierId, c.items]));

  res.json({ suppliers: rows.map((s) => ({ ...s, itemCount: countMap.get(s.id) ?? 0 })) });
});

const createSupplierSchema = z.object({
  name: z.string().trim().min(1),
  accountNumber: z.string().trim().optional(),
  orderUrl: z.string().trim().url().optional(),
  phone: z.string().trim().optional(),
  website: z.string().trim().optional(),
  repContactId: z.number().int().positive().nullable().optional(),
  notes: z.string().optional(),
});

router.post("/organizations/:orgId/suppliers", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const parsed = createSupplierSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const body = parsed.data;

  // The same shared-company path the referrals module uses, so a distributor
  // already known to the platform is matched rather than duplicated.
  const companyId = await findOrCreateCompany(orgId, body.name);
  if (!companyId) {
    res.status(400).json({ error: "Could not resolve the company" });
    return;
  }

  if (body.repContactId) {
    const [rep] = await db
      .select({ id: contactsTable.id })
      .from(contactsTable)
      .where(and(eq(contactsTable.id, body.repContactId), eq(contactsTable.organizationId, orgId)))
      .limit(1);
    if (!rep) {
      res.status(404).json({ error: "Contact not found" });
      return;
    }
  }

  const [existing] = await db
    .select({ id: suppliersTable.id })
    .from(suppliersTable)
    .where(and(eq(suppliersTable.organizationId, orgId), eq(suppliersTable.companyId, companyId)))
    .limit(1);
  if (existing) {
    res.status(409).json({ error: "ALREADY_A_SUPPLIER", message: "You already buy from this company", id: existing.id });
    return;
  }

  const fill: Record<string, string> = {};
  if (body.phone) fill.phone = body.phone;
  if (body.website) fill.website = body.website;
  if (Object.keys(fill).length > 0) {
    const [current] = await db.select().from(companiesTable).where(eq(companiesTable.id, companyId)).limit(1);
    const patch: Record<string, string> = {};
    for (const [k, v] of Object.entries(fill)) if (!(current as Record<string, unknown>)[k]) patch[k] = v;
    if (Object.keys(patch).length > 0) await db.update(companiesTable).set(patch).where(eq(companiesTable.id, companyId));
  }

  const [created] = await db
    .insert(suppliersTable)
    .values({
      organizationId: orgId,
      companyId,
      repContactId: body.repContactId ?? null,
      accountNumber: body.accountNumber ?? null,
      orderUrl: body.orderUrl ?? null,
      notes: body.notes ?? null,
    })
    .returning();

  res.status(201).json({ ...created, name: body.name });
});

// ─── Stock locations ─────────────────────────────────────────────────────

router.get("/organizations/:orgId/stock-locations", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const rows = await db
    .select()
    .from(stockLocationsTable)
    .where(eq(stockLocationsTable.organizationId, orgId))
    .orderBy(asc(stockLocationsTable.name));
  res.json({ locations: rows });
});

router.post("/organizations/:orgId/stock-locations", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const parsed = z.object({ name: z.string().trim().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [created] = await db
    .insert(stockLocationsTable)
    .values({ organizationId: orgId, name: parsed.data.name })
    .onConflictDoNothing({ target: [stockLocationsTable.organizationId, stockLocationsTable.name] })
    .returning();
  if (!created) {
    res.status(409).json({ error: "ALREADY_EXISTS", message: "A location with that name already exists" });
    return;
  }
  res.status(201).json(created);
});

// ─── Stock items ─────────────────────────────────────────────────────────

function formatItem(row: typeof stockItemsTable.$inferSelect, extra: { supplierName?: string | null; locationName?: string | null } = {}) {
  return {
    id: row.id,
    binNumber: row.binNumber,
    name: row.name,
    sku: row.sku,
    supplierSku: row.supplierSku,
    barcode: row.barcode,
    quantityOnHand: row.quantityOnHand,
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    unit: row.unit,
    cost: Number(row.cost),
    expiryDate: row.expiryDate,
    supplierId: row.supplierId,
    supplierName: extra.supplierName ?? null,
    locationId: row.locationId,
    locationName: extra.locationName ?? null,
    needsReorder: needsReorder(row),
    archived: row.archivedAt !== null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

router.get("/organizations/:orgId/stock-items", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const { search, lowOnly, bin } = req.query as { search?: string; lowOnly?: string; bin?: string };

  const filters = [eq(stockItemsTable.organizationId, orgId)];
  if (req.query.includeArchived !== "true") filters.push(isNull(stockItemsTable.archivedAt));
  if (search?.trim()) {
    const term = `%${search.trim()}%`;
    filters.push(or(ilike(stockItemsTable.name, term), ilike(stockItemsTable.sku, term), ilike(stockItemsTable.barcode, term))!);
  }
  if (bin) {
    const binNumber = parseInt(bin, 10);
    if (Number.isFinite(binNumber)) filters.push(eq(stockItemsTable.binNumber, binNumber));
  }
  if (lowOnly === "true") {
    filters.push(sql`${stockItemsTable.quantityOnHand} <= ${stockItemsTable.minQuantity}`);
  }

  const rows = await db
    .select({
      item: stockItemsTable,
      supplierName: companiesTable.name,
      locationName: stockLocationsTable.name,
    })
    .from(stockItemsTable)
    .leftJoin(suppliersTable, eq(suppliersTable.id, stockItemsTable.supplierId))
    .leftJoin(companiesTable, eq(companiesTable.id, suppliersTable.companyId))
    .leftJoin(stockLocationsTable, eq(stockLocationsTable.id, stockItemsTable.locationId))
    .where(and(...filters))
    .orderBy(asc(stockItemsTable.binNumber))
    .limit(500);

  const [{ low }] = await db
    .select({ low: sql<number>`count(*) filter (where ${stockItemsTable.quantityOnHand} <= ${stockItemsTable.minQuantity})::int` })
    .from(stockItemsTable)
    .where(and(eq(stockItemsTable.organizationId, orgId), isNull(stockItemsTable.archivedAt)));

  res.json({
    items: rows.map((r) => formatItem(r.item, { supplierName: r.supplierName, locationName: r.locationName })),
    total: rows.length,
    lowCount: low,
  });
});

const itemSchema = z.object({
  binNumber: z.number().int().positive(),
  name: z.string().trim().min(1),
  sku: z.string().trim().nullable().optional(),
  supplierSku: z.string().trim().nullable().optional(),
  barcode: z.string().trim().nullable().optional(),
  supplierId: z.number().int().positive().nullable().optional(),
  locationId: z.number().int().positive().nullable().optional(),
  quantityOnHand: z.number().int().min(0).optional(),
  minQuantity: z.number().int().min(0).optional(),
  maxQuantity: z.number().int().min(0).nullable().optional(),
  unit: z.string().trim().optional(),
  cost: z.number().min(0).optional(),
  expiryDate: z.string().nullable().optional(),
});

router.post("/organizations/:orgId/stock-items", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const parsed = itemSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const body = parsed.data;

  if (body.supplierId) {
    const [supplier] = await db
      .select({ id: suppliersTable.id })
      .from(suppliersTable)
      .where(and(eq(suppliersTable.id, body.supplierId), eq(suppliersTable.organizationId, orgId)))
      .limit(1);
    if (!supplier) {
      res.status(404).json({ error: "Supplier not found" });
      return;
    }
  }
  if (body.locationId) {
    const [location] = await db
      .select({ id: stockLocationsTable.id })
      .from(stockLocationsTable)
      .where(and(eq(stockLocationsTable.id, body.locationId), eq(stockLocationsTable.organizationId, orgId)))
      .limit(1);
    if (!location) {
      res.status(404).json({ error: "Location not found" });
      return;
    }
  }

  const [existing] = await db
    .select({ id: stockItemsTable.id })
    .from(stockItemsTable)
    .where(and(eq(stockItemsTable.organizationId, orgId), eq(stockItemsTable.binNumber, body.binNumber)))
    .limit(1);
  if (existing) {
    res.status(409).json({ error: "BIN_TAKEN", message: `Bin ${body.binNumber} is already in use`, id: existing.id });
    return;
  }

  const [created] = await db
    .insert(stockItemsTable)
    .values({
      organizationId: orgId,
      binNumber: body.binNumber,
      name: body.name,
      sku: body.sku ?? null,
      supplierSku: body.supplierSku ?? null,
      barcode: body.barcode ?? null,
      supplierId: body.supplierId ?? null,
      locationId: body.locationId ?? null,
      quantityOnHand: body.quantityOnHand ?? 0,
      minQuantity: body.minQuantity ?? 0,
      maxQuantity: body.maxQuantity ?? null,
      unit: body.unit ?? "each",
      cost: (body.cost ?? 0).toFixed(2),
      expiryDate: body.expiryDate ?? null,
    })
    .returning();

  // An item added already below its reorder point needs ordering now, not
  // the next time somebody happens to take one.
  const reorder = await reviewReorder(orgId, created);

  res.status(201).json({ ...formatItem(created), reorder });
});

router.put("/organizations/:orgId/stock-items/:id", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);
  const parsed = itemSchema.partial().extend({ archived: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { archived, quantityOnHand, cost, ...rest } = parsed.data;

  // The count is only ever changed through a movement, so it keeps a history
  // and an audit trail. Letting an edit form set it would lose both.
  if (quantityOnHand !== undefined) {
    res.status(400).json({
      error: "USE_A_MOVEMENT",
      message: "Record a count with a stock movement so it keeps its history",
    });
    return;
  }

  const patch: Record<string, unknown> = { ...rest };
  if (cost !== undefined) patch.cost = cost.toFixed(2);
  if (archived !== undefined) patch.archivedAt = archived ? new Date() : null;

  const [updated] = await db
    .update(stockItemsTable)
    .set(patch)
    .where(and(eq(stockItemsTable.id, id), eq(stockItemsTable.organizationId, orgId)))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Item not found" });
    return;
  }

  // Raising the reorder point above what is on the shelf is the same
  // situation as taking the last one off it.
  const reorder = await reviewReorder(orgId, updated);

  res.json({ ...formatItem(updated), reorder });
});

router.get("/organizations/:orgId/stock-items/:id", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);

  const [row] = await db
    .select({ item: stockItemsTable, supplierName: companiesTable.name, locationName: stockLocationsTable.name })
    .from(stockItemsTable)
    .leftJoin(suppliersTable, eq(suppliersTable.id, stockItemsTable.supplierId))
    .leftJoin(companiesTable, eq(companiesTable.id, suppliersTable.companyId))
    .leftJoin(stockLocationsTable, eq(stockLocationsTable.id, stockItemsTable.locationId))
    .where(and(eq(stockItemsTable.id, id), eq(stockItemsTable.organizationId, orgId)))
    .limit(1);
  if (!row) {
    res.status(404).json({ error: "Item not found" });
    return;
  }

  const movements = await db
    .select({
      id: stockMovementsTable.id,
      type: stockMovementsTable.type,
      quantityChange: stockMovementsTable.quantityChange,
      newBalance: stockMovementsTable.newBalance,
      note: stockMovementsTable.note,
      createdAt: stockMovementsTable.createdAt,
      userName: usersTable.name,
    })
    .from(stockMovementsTable)
    .leftJoin(usersTable, eq(usersTable.id, stockMovementsTable.userId))
    .where(and(eq(stockMovementsTable.organizationId, orgId), eq(stockMovementsTable.itemId, id)))
    .orderBy(desc(stockMovementsTable.createdAt))
    .limit(100);

  res.json({
    ...formatItem(row.item, { supplierName: row.supplierName, locationName: row.locationName }),
    movements: movements.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
  });
});

// ─── Movements ───────────────────────────────────────────────────────────

const movementSchema = z.object({
  itemId: z.number().int().positive(),
  type: z.enum(MOVEMENT_TYPES),
  quantity: z.number().int().positive().optional(),
  countedQuantity: z.number().int().min(0).optional(),
  note: z.string().nullable().optional(),
});

const MOVEMENT_ERRORS: Record<string, { status: number; message: string }> = {
  NOT_FOUND: { status: 404, message: "Item not found" },
  ARCHIVED: { status: 409, message: "That item is archived" },
  COUNT_REQUIRED: { status: 400, message: "An adjustment needs the counted quantity" },
  QUANTITY_REQUIRED: { status: 400, message: "A quantity above zero is required" },
  INSUFFICIENT_STOCK: { status: 409, message: "That is more than the bin holds — record a count instead" },
};

router.post("/organizations/:orgId/stock-movements", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const userId = req.session?.userId ?? null;
  const parsed = movementSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const result = await recordMovement({ orgId, userId, ...parsed.data });
  if ("error" in result) {
    const known = MOVEMENT_ERRORS[result.error];
    res.status(known?.status ?? 400).json({ error: result.error, message: known?.message ?? "Could not record that" });
    return;
  }

  if (result.reorder) {
    await db.insert(activityTable).values({
      organizationId: orgId,
      type: "stock_reorder",
      title: `${result.item.name} added to an order`,
      description: `Bin ${result.item.binNumber} fell to ${result.item.quantityOnHand}; ${result.reorder.quantityOrdered} queued`,
    });
  }

  res.status(201).json({
    item: formatItem(result.item),
    movement: { ...result.movement, createdAt: result.movement.createdAt.toISOString() },
    reorder: result.reorder,
  });
});

router.get("/organizations/:orgId/stock-movements", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? "100"), 10) || 100, 1), 200);

  const rows = await db
    .select({
      id: stockMovementsTable.id,
      itemId: stockMovementsTable.itemId,
      itemName: stockItemsTable.name,
      binNumber: stockItemsTable.binNumber,
      type: stockMovementsTable.type,
      quantityChange: stockMovementsTable.quantityChange,
      newBalance: stockMovementsTable.newBalance,
      note: stockMovementsTable.note,
      createdAt: stockMovementsTable.createdAt,
      userName: usersTable.name,
    })
    .from(stockMovementsTable)
    .innerJoin(stockItemsTable, eq(stockItemsTable.id, stockMovementsTable.itemId))
    .leftJoin(usersTable, eq(usersTable.id, stockMovementsTable.userId))
    .where(eq(stockMovementsTable.organizationId, orgId))
    .orderBy(desc(stockMovementsTable.createdAt))
    .limit(limit);

  res.json({ movements: rows.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })) });
});

export default router;
