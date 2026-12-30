import { Router, type IRouter } from "express";
import {
  db,
  activityTable,
  companiesTable,
  contactsTable,
  referralSourcesTable,
  referralsTable,
  usersTable,
  visitsTable,
  REFERRAL_SOURCE_STATUSES,
  VISIT_KINDS,
  VISIT_OUTCOMES,
} from "@workspace/db";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { findOrCreateCompany } from "../lib/contacts";

const router: IRouter = Router();

/**
 * The referrals module: which practices send work, who owns the relationship,
 * what the reps did about it, and what came back.
 *
 * It owns referral_sources, visits and referrals. The company and the people
 * at it are platform core, shared with every other module, so a practice
 * invited to a study club and a practice a rep visits are one record.
 */

const orgIdOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);
const idOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "YYYY-MM" for a date, in UTC: a month label carries no timezone. */
function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The n month labels ending with the current month, oldest first. */
function recentMonths(n: number, from: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - i, 1));
    out.push(monthKey(d));
  }
  return out;
}

/**
 * A raw `max(timestamp)` comes back from the driver as a string, not a Date,
 * because drizzle only applies a column's parser to that column. Going
 * through Date here means the caller does not have to know which it got.
 */
function asIso(value: Date | string | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

function formatSource(row: {
  id: number; companyId: number; status: string; ownerUserId: number | null;
  territory: string | null; notes: string | null; firstReferredAt: Date | null; createdAt: Date;
}, extra: {
  companyName?: string; address?: string | null; city?: string | null; category?: string | null;
  phone?: string | null; ownerName?: string | null; lastVisitAt?: Date | string | null;
  visitCount?: number; patients?: number; revenue?: string | number;
} = {}) {
  return {
    id: row.id,
    companyId: row.companyId,
    companyName: extra.companyName ?? "",
    address: extra.address ?? null,
    city: extra.city ?? null,
    category: extra.category ?? null,
    phone: extra.phone ?? null,
    status: row.status,
    ownerUserId: row.ownerUserId,
    ownerName: extra.ownerName ?? null,
    territory: row.territory,
    notes: row.notes,
    visitCount: extra.visitCount ?? 0,
    lastVisitAt: asIso(extra.lastVisitAt),
    patients: extra.patients ?? 0,
    revenue: Number(extra.revenue ?? 0),
    firstReferredAt: row.firstReferredAt ? row.firstReferredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

// ─── Referral sources ────────────────────────────────────────────────────

// GET /organizations/:orgId/referral-sources
router.get("/organizations/:orgId/referral-sources", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const { search, status, territory } = req.query as { search?: string; status?: string; territory?: string };
  const ownerRaw = req.query.ownerUserId as string | undefined;
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? "100"), 10) || 100, 1), 200);
  const offset = Math.max(parseInt(String(req.query.offset ?? "0"), 10) || 0, 0);

  const filters = [eq(referralSourcesTable.organizationId, orgId)];
  if (status && (REFERRAL_SOURCE_STATUSES as readonly string[]).includes(status)) {
    filters.push(eq(referralSourcesTable.status, status));
  }
  if (territory?.trim()) filters.push(eq(referralSourcesTable.territory, territory.trim()));
  if (ownerRaw === "none") {
    filters.push(sql`${referralSourcesTable.ownerUserId} is null`);
  } else if (ownerRaw) {
    const ownerId = parseInt(ownerRaw, 10);
    if (Number.isFinite(ownerId)) filters.push(eq(referralSourcesTable.ownerUserId, ownerId));
  }
  if (search?.trim()) {
    const term = `%${search.trim()}%`;
    filters.push(or(ilike(companiesTable.name, term), ilike(companiesTable.city, term))!);
  }

  const rows = await db
    .select({
      source: referralSourcesTable,
      companyName: companiesTable.name,
      address: companiesTable.address,
      city: companiesTable.city,
      category: companiesTable.category,
      phone: companiesTable.phone,
      ownerName: usersTable.name,
    })
    .from(referralSourcesTable)
    .innerJoin(companiesTable, eq(companiesTable.id, referralSourcesTable.companyId))
    .leftJoin(usersTable, eq(usersTable.id, referralSourcesTable.ownerUserId))
    .where(and(...filters))
    .orderBy(asc(companiesTable.name))
    .limit(limit)
    .offset(offset);

  const companyIds = rows.map((r) => r.source.companyId);
  const visitStats = new Map<number, { count: number; last: Date | string }>();
  const referralStats = new Map<number, { patients: number; revenue: number }>();
  if (companyIds.length > 0) {
    const vs = await db
      .select({
        companyId: visitsTable.companyId,
        count: sql<number>`count(*)::int`,
        last: sql<Date | string>`max(${visitsTable.visitedAt})`,
      })
      .from(visitsTable)
      .where(and(eq(visitsTable.organizationId, orgId), inArray(visitsTable.companyId, companyIds)))
      .groupBy(visitsTable.companyId);
    for (const v of vs) visitStats.set(v.companyId, { count: v.count, last: v.last });

    const rs = await db
      .select({
        companyId: referralsTable.companyId,
        patients: sql<number>`coalesce(sum(${referralsTable.patients}), 0)::int`,
        revenue: sql<string>`coalesce(sum(${referralsTable.revenue}), 0)::text`,
      })
      .from(referralsTable)
      .where(and(eq(referralsTable.organizationId, orgId), inArray(referralsTable.companyId, companyIds)))
      .groupBy(referralsTable.companyId);
    for (const r of rs) referralStats.set(r.companyId, { patients: r.patients, revenue: Number(r.revenue) });
  }

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(referralSourcesTable)
    .innerJoin(companiesTable, eq(companiesTable.id, referralSourcesTable.companyId))
    .where(and(...filters));

  res.json({
    sources: rows.map((r) => formatSource(r.source, {
      companyName: r.companyName,
      address: r.address,
      city: r.city,
      category: r.category,
      phone: r.phone,
      ownerName: r.ownerName,
      visitCount: visitStats.get(r.source.companyId)?.count ?? 0,
      lastVisitAt: visitStats.get(r.source.companyId)?.last ?? null,
      patients: referralStats.get(r.source.companyId)?.patients ?? 0,
      revenue: referralStats.get(r.source.companyId)?.revenue ?? 0,
    })),
    total: count,
  });
});

const createSourceSchema = z.object({
  companyId: z.number().int().positive().optional(),
  companyName: z.string().trim().min(1).optional(),
  category: z.string().trim().optional(),
  address: z.string().trim().optional(),
  city: z.string().trim().optional(),
  region: z.string().trim().optional(),
  postalCode: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  status: z.enum(REFERRAL_SOURCE_STATUSES).optional(),
  ownerUserId: z.number().int().positive().nullable().optional(),
  territory: z.string().trim().optional(),
  notes: z.string().optional(),
});

// POST /organizations/:orgId/referral-sources
router.post("/organizations/:orgId/referral-sources", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const parsed = createSourceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const body = parsed.data;
  if (!body.companyId && !body.companyName) {
    res.status(400).json({ error: "Either companyId or companyName is required" });
    return;
  }

  // Resolve the company first: an existing one by id, or the shared
  // find-or-create so a practice already known to another module is reused
  // rather than duplicated.
  let companyId = body.companyId ?? null;
  if (companyId) {
    const [existing] = await db
      .select({ id: companiesTable.id })
      .from(companiesTable)
      .where(and(eq(companiesTable.id, companyId), eq(companiesTable.organizationId, orgId)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: "Company not found" });
      return;
    }
  } else {
    companyId = await findOrCreateCompany(orgId, body.companyName!);
  }
  if (!companyId) {
    res.status(400).json({ error: "Could not resolve the company" });
    return;
  }

  // Fill in company details the caller supplied, without overwriting what is
  // already recorded: another module may know better than this form.
  const companyPatch: Record<string, string> = {};
  for (const key of ["category", "address", "city", "region", "postalCode", "phone"] as const) {
    const value = body[key];
    if (value) companyPatch[key] = value;
  }
  if (Object.keys(companyPatch).length > 0) {
    const [current] = await db.select().from(companiesTable).where(eq(companiesTable.id, companyId)).limit(1);
    const fill: Record<string, string> = {};
    for (const [key, value] of Object.entries(companyPatch)) {
      if (!(current as Record<string, unknown>)[key]) fill[key] = value;
    }
    if (Object.keys(fill).length > 0) {
      await db.update(companiesTable).set(fill).where(eq(companiesTable.id, companyId));
    }
  }

  const [existingSource] = await db
    .select({ id: referralSourcesTable.id })
    .from(referralSourcesTable)
    .where(and(eq(referralSourcesTable.organizationId, orgId), eq(referralSourcesTable.companyId, companyId)))
    .limit(1);
  if (existingSource) {
    res.status(409).json({
      error: "ALREADY_A_SOURCE",
      message: "This practice is already a referral source",
      id: existingSource.id,
    });
    return;
  }

  const [created] = await db
    .insert(referralSourcesTable)
    .values({
      organizationId: orgId,
      companyId,
      status: body.status ?? "prospect",
      ownerUserId: body.ownerUserId ?? null,
      territory: body.territory ?? null,
      notes: body.notes ?? null,
    })
    .returning();

  const [company] = await db.select().from(companiesTable).where(eq(companiesTable.id, companyId)).limit(1);
  await db.insert(activityTable).values({
    organizationId: orgId,
    type: "referral_source_added",
    title: `${company.name} added as a referral source`,
    description: body.territory ? `Territory: ${body.territory}` : "Added to the referral map",
  });

  res.status(201).json(formatSource(created, {
    companyName: company.name,
    address: company.address,
    city: company.city,
    category: company.category,
    phone: company.phone,
  }));
});

// GET /organizations/:orgId/referral-sources/:id — the whole relationship
router.get("/organizations/:orgId/referral-sources/:id", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);

  const [row] = await db
    .select({
      source: referralSourcesTable,
      company: companiesTable,
      ownerName: usersTable.name,
    })
    .from(referralSourcesTable)
    .innerJoin(companiesTable, eq(companiesTable.id, referralSourcesTable.companyId))
    .leftJoin(usersTable, eq(usersTable.id, referralSourcesTable.ownerUserId))
    .where(and(eq(referralSourcesTable.id, id), eq(referralSourcesTable.organizationId, orgId)))
    .limit(1);
  if (!row) {
    res.status(404).json({ error: "Referral source not found" });
    return;
  }

  const visits = await db
    .select({
      id: visitsTable.id,
      kind: visitsTable.kind,
      outcome: visitsTable.outcome,
      notes: visitsTable.notes,
      visitedAt: visitsTable.visitedAt,
      userName: usersTable.name,
      contactId: visitsTable.contactId,
      contactName: contactsTable.name,
    })
    .from(visitsTable)
    .leftJoin(usersTable, eq(usersTable.id, visitsTable.userId))
    .leftJoin(contactsTable, eq(contactsTable.id, visitsTable.contactId))
    .where(and(eq(visitsTable.organizationId, orgId), eq(visitsTable.companyId, row.source.companyId)))
    .orderBy(desc(visitsTable.visitedAt))
    .limit(50);

  const months = await db
    .select({
      month: referralsTable.month,
      patients: referralsTable.patients,
      revenue: referralsTable.revenue,
      notes: referralsTable.notes,
    })
    .from(referralsTable)
    .where(and(eq(referralsTable.organizationId, orgId), eq(referralsTable.companyId, row.source.companyId)))
    .orderBy(desc(referralsTable.month))
    .limit(24);

  // The people at this practice, from the shared contact book: the same
  // records the events module invites.
  const people = await db
    .select({
      id: contactsTable.id,
      name: contactsTable.name,
      email: contactsTable.email,
      title: contactsTable.title,
      specialty: contactsTable.specialty,
    })
    .from(contactsTable)
    .where(and(eq(contactsTable.organizationId, orgId), eq(contactsTable.companyId, row.source.companyId)))
    .orderBy(asc(contactsTable.name));

  res.json({
    ...formatSource(row.source, {
      companyName: row.company.name,
      address: row.company.address,
      city: row.company.city,
      category: row.company.category,
      phone: row.company.phone,
      ownerName: row.ownerName,
      visitCount: visits.length,
      lastVisitAt: visits[0]?.visitedAt ?? null,
      patients: months.reduce((sum, m) => sum + m.patients, 0),
      revenue: months.reduce((sum, m) => sum + Number(m.revenue), 0),
    }),
    company: {
      id: row.company.id,
      name: row.company.name,
      website: row.company.website,
      address: row.company.address,
      city: row.company.city,
      region: row.company.region,
      postalCode: row.company.postalCode,
      category: row.company.category,
      phone: row.company.phone,
    },
    visits: visits.map((v) => ({
      id: v.id,
      kind: v.kind,
      outcome: v.outcome,
      notes: v.notes,
      visitedAt: v.visitedAt.toISOString(),
      userName: v.userName,
      contactId: v.contactId,
      contactName: v.contactName,
    })),
    months: months.map((m) => ({
      month: m.month,
      patients: m.patients,
      revenue: Number(m.revenue),
      notes: m.notes,
    })),
    people,
  });
});

const updateSourceSchema = z.object({
  status: z.enum(REFERRAL_SOURCE_STATUSES).optional(),
  ownerUserId: z.number().int().positive().nullable().optional(),
  territory: z.string().trim().nullable().optional(),
  notes: z.string().nullable().optional(),
});

// PUT /organizations/:orgId/referral-sources/:id
router.put("/organizations/:orgId/referral-sources/:id", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = idOf(req.params.id);
  const parsed = updateSourceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [updated] = await db
    .update(referralSourcesTable)
    .set(parsed.data)
    .where(and(eq(referralSourcesTable.id, id), eq(referralSourcesTable.organizationId, orgId)))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Referral source not found" });
    return;
  }
  const [company] = await db.select().from(companiesTable).where(eq(companiesTable.id, updated.companyId)).limit(1);
  res.json(formatSource(updated, {
    companyName: company.name,
    address: company.address,
    city: company.city,
    category: company.category,
    phone: company.phone,
  }));
});

export default router;
