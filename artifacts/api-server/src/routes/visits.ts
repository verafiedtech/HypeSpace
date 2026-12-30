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
  VISIT_KINDS,
  VISIT_OUTCOMES,
} from "@workspace/db";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";

const router: IRouter = Router();

/**
 * Visits, the monthly referral figures, and the attribution view that puts
 * the two together: did calling on a practice change what it sends back.
 */

const orgIdOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthsBack(n: number, from: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(monthKey(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - i, 1))));
  }
  return out;
}

// ─── Visits ──────────────────────────────────────────────────────────────

// GET /organizations/:orgId/visits
router.get("/organizations/:orgId/visits", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? "100"), 10) || 100, 1), 200);
  const offset = Math.max(parseInt(String(req.query.offset ?? "0"), 10) || 0, 0);

  const filters = [eq(visitsTable.organizationId, orgId)];
  const companyRaw = req.query.companyId as string | undefined;
  if (companyRaw) {
    const companyId = parseInt(companyRaw, 10);
    if (Number.isFinite(companyId)) filters.push(eq(visitsTable.companyId, companyId));
  }
  const userRaw = req.query.userId as string | undefined;
  if (userRaw) {
    const userId = parseInt(userRaw, 10);
    if (Number.isFinite(userId)) filters.push(eq(visitsTable.userId, userId));
  }
  const since = req.query.since as string | undefined;
  if (since && !Number.isNaN(Date.parse(since))) {
    filters.push(gte(visitsTable.visitedAt, new Date(since)));
  }

  const rows = await db
    .select({
      id: visitsTable.id,
      companyId: visitsTable.companyId,
      companyName: companiesTable.name,
      contactId: visitsTable.contactId,
      contactName: contactsTable.name,
      userId: visitsTable.userId,
      userName: usersTable.name,
      kind: visitsTable.kind,
      outcome: visitsTable.outcome,
      notes: visitsTable.notes,
      visitedAt: visitsTable.visitedAt,
    })
    .from(visitsTable)
    .innerJoin(companiesTable, eq(companiesTable.id, visitsTable.companyId))
    .leftJoin(contactsTable, eq(contactsTable.id, visitsTable.contactId))
    .leftJoin(usersTable, eq(usersTable.id, visitsTable.userId))
    .where(and(...filters))
    .orderBy(desc(visitsTable.visitedAt))
    .limit(limit)
    .offset(offset);

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(visitsTable)
    .where(and(...filters));

  res.json({
    visits: rows.map((v) => ({ ...v, visitedAt: v.visitedAt.toISOString() })),
    total: count,
  });
});

const createVisitSchema = z.object({
  companyId: z.number().int().positive(),
  contactId: z.number().int().positive().nullable().optional(),
  kind: z.enum(VISIT_KINDS).optional(),
  outcome: z.enum(VISIT_OUTCOMES).optional(),
  notes: z.string().optional(),
  visitedAt: z.string().optional(),
});

// POST /organizations/:orgId/visits — log a call
router.post("/organizations/:orgId/visits", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const userId = req.session?.userId;
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const parsed = createVisitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const body = parsed.data;

  const [company] = await db
    .select({ id: companiesTable.id, name: companiesTable.name })
    .from(companiesTable)
    .where(and(eq(companiesTable.id, body.companyId), eq(companiesTable.organizationId, orgId)))
    .limit(1);
  if (!company) {
    res.status(404).json({ error: "Company not found" });
    return;
  }

  // A contact must belong to this org, and to this company: a visit note
  // attached to the wrong person's history is worse than none.
  if (body.contactId) {
    const [contact] = await db
      .select({ id: contactsTable.id, companyId: contactsTable.companyId })
      .from(contactsTable)
      .where(and(eq(contactsTable.id, body.contactId), eq(contactsTable.organizationId, orgId)))
      .limit(1);
    if (!contact) {
      res.status(404).json({ error: "Contact not found" });
      return;
    }
    if (contact.companyId !== body.companyId) {
      res.status(400).json({ error: "That contact does not work at this company" });
      return;
    }
  }

  const visitedAt = body.visitedAt && !Number.isNaN(Date.parse(body.visitedAt))
    ? new Date(body.visitedAt)
    : new Date();

  const [created] = await db
    .insert(visitsTable)
    .values({
      organizationId: orgId,
      companyId: body.companyId,
      contactId: body.contactId ?? null,
      userId,
      kind: body.kind ?? "drop_in",
      outcome: body.outcome ?? "met",
      notes: body.notes ?? null,
      visitedAt,
    })
    .returning();

  // Seeing someone keeps the shared contact's last-seen date current, so the
  // events module shows the same recency.
  if (body.contactId) {
    await db.update(contactsTable).set({ lastSeenAt: visitedAt }).where(eq(contactsTable.id, body.contactId));
  }

  await db.insert(activityTable).values({
    organizationId: orgId,
    type: "visit_logged",
    title: `Visit logged at ${company.name}`,
    description: created.notes ? created.notes.slice(0, 200) : `${created.kind.replace("_", " ")} — ${created.outcome.replace("_", " ")}`,
  });

  res.status(201).json({ ...created, visitedAt: created.visitedAt.toISOString(), createdAt: created.createdAt.toISOString() });
});

// DELETE /organizations/:orgId/visits/:id
router.delete("/organizations/:orgId/visits/:id", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const id = parseInt(String(req.params.id), 10);
  const [deleted] = await db
    .delete(visitsTable)
    .where(and(eq(visitsTable.id, id), eq(visitsTable.organizationId, orgId)))
    .returning({ id: visitsTable.id });
  if (!deleted) {
    res.status(404).json({ error: "Visit not found" });
    return;
  }
  res.status(204).send();
});

// ─── Monthly referral figures ────────────────────────────────────────────

// GET /organizations/:orgId/referrals?month=YYYY-MM
router.get("/organizations/:orgId/referrals", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const filters = [eq(referralsTable.organizationId, orgId)];
  const month = req.query.month as string | undefined;
  if (month) {
    if (!MONTH.test(month)) {
      res.status(400).json({ error: "month must be YYYY-MM" });
      return;
    }
    filters.push(eq(referralsTable.month, month));
  }
  const companyRaw = req.query.companyId as string | undefined;
  if (companyRaw) {
    const companyId = parseInt(companyRaw, 10);
    if (Number.isFinite(companyId)) filters.push(eq(referralsTable.companyId, companyId));
  }

  const rows = await db
    .select({
      id: referralsTable.id,
      companyId: referralsTable.companyId,
      companyName: companiesTable.name,
      userId: referralsTable.userId,
      userName: usersTable.name,
      month: referralsTable.month,
      patients: referralsTable.patients,
      revenue: referralsTable.revenue,
      notes: referralsTable.notes,
    })
    .from(referralsTable)
    .innerJoin(companiesTable, eq(companiesTable.id, referralsTable.companyId))
    .leftJoin(usersTable, eq(usersTable.id, referralsTable.userId))
    .where(and(...filters))
    .orderBy(desc(referralsTable.month), desc(referralsTable.revenue))
    .limit(500);

  res.json({
    referrals: rows.map((r) => ({ ...r, revenue: Number(r.revenue) })),
    totals: {
      patients: rows.reduce((sum, r) => sum + r.patients, 0),
      revenue: rows.reduce((sum, r) => sum + Number(r.revenue), 0),
    },
  });
});

const recordReferralSchema = z.object({
  companyId: z.number().int().positive(),
  month: z.string().regex(MONTH, "month must be YYYY-MM"),
  patients: z.number().int().min(0),
  revenue: z.number().min(0).optional(),
  notes: z.string().nullable().optional(),
});

// PUT /organizations/:orgId/referrals — record or correct one month's figure
router.put("/organizations/:orgId/referrals", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const parsed = recordReferralSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const body = parsed.data;

  // Only a company this org already tracks as a source: the figure is about
  // the relationship, so the relationship has to exist.
  const [source] = await db
    .select({ id: referralSourcesTable.id, ownerUserId: referralSourcesTable.ownerUserId, firstReferredAt: referralSourcesTable.firstReferredAt })
    .from(referralSourcesTable)
    .where(and(eq(referralSourcesTable.organizationId, orgId), eq(referralSourcesTable.companyId, body.companyId)))
    .limit(1);
  if (!source) {
    res.status(404).json({ error: "That company is not a referral source" });
    return;
  }

  const revenue = (body.revenue ?? 0).toFixed(2);
  const [row] = await db
    .insert(referralsTable)
    .values({
      organizationId: orgId,
      companyId: body.companyId,
      userId: source.ownerUserId,
      month: body.month,
      patients: body.patients,
      revenue,
      notes: body.notes ?? null,
    })
    .onConflictDoUpdate({
      target: [referralsTable.organizationId, referralsTable.companyId, referralsTable.month],
      set: { patients: body.patients, revenue, notes: body.notes ?? null, updatedAt: new Date() },
    })
    .returning();

  // A source that has sent patients is active, and keeps the date it first
  // did. Both are derived here rather than asked of the user.
  if (body.patients > 0) {
    await db
      .update(referralSourcesTable)
      .set({
        status: "active",
        firstReferredAt: source.firstReferredAt ?? new Date(`${body.month}-01T00:00:00Z`),
      })
      .where(eq(referralSourcesTable.id, source.id));
  }

  res.json({ ...row, revenue: Number(row.revenue) });
});

// ─── Attribution ─────────────────────────────────────────────────────────

// GET /organizations/:orgId/territory — did the calls move the numbers
router.get("/organizations/:orgId/territory", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const windowMonths = Math.min(Math.max(parseInt(String(req.query.months ?? "6"), 10) || 6, 1), 24);
  const months = monthsBack(windowMonths);
  const since = new Date(`${months[0]}-01T00:00:00Z`);

  const byMonth = await db
    .select({
      month: referralsTable.month,
      patients: sql<number>`coalesce(sum(${referralsTable.patients}), 0)::int`,
      revenue: sql<string>`coalesce(sum(${referralsTable.revenue}), 0)::text`,
      sources: sql<number>`count(distinct ${referralsTable.companyId})::int`,
    })
    .from(referralsTable)
    .where(and(eq(referralsTable.organizationId, orgId), inArray(referralsTable.month, months)))
    .groupBy(referralsTable.month)
    .orderBy(asc(referralsTable.month));

  const visitsByMonth = await db
    .select({
      month: sql<string>`to_char(${visitsTable.visitedAt} at time zone 'UTC', 'YYYY-MM')`,
      visits: sql<number>`count(*)::int`,
    })
    .from(visitsTable)
    .where(and(eq(visitsTable.organizationId, orgId), gte(visitsTable.visitedAt, since)))
    .groupBy(sql`to_char(${visitsTable.visitedAt} at time zone 'UTC', 'YYYY-MM')`);
  const visitMap = new Map(visitsByMonth.map((v) => [v.month, v.visits]));
  const referralMap = new Map(byMonth.map((m) => [m.month, m]));

  // Per owner: their sources, their calls, what came back.
  const byOwner = await db
    .select({
      ownerUserId: referralSourcesTable.ownerUserId,
      ownerName: usersTable.name,
      sources: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where ${referralSourcesTable.status} = 'active')::int`,
    })
    .from(referralSourcesTable)
    .leftJoin(usersTable, eq(usersTable.id, referralSourcesTable.ownerUserId))
    .where(eq(referralSourcesTable.organizationId, orgId))
    .groupBy(referralSourcesTable.ownerUserId, usersTable.name);

  const ownerVisits = await db
    .select({ userId: visitsTable.userId, visits: sql<number>`count(*)::int` })
    .from(visitsTable)
    .where(and(eq(visitsTable.organizationId, orgId), gte(visitsTable.visitedAt, since)))
    .groupBy(visitsTable.userId);
  const ownerVisitMap = new Map(ownerVisits.map((o) => [o.userId, o.visits]));

  const ownerRevenue = await db
    .select({
      userId: referralsTable.userId,
      patients: sql<number>`coalesce(sum(${referralsTable.patients}), 0)::int`,
      revenue: sql<string>`coalesce(sum(${referralsTable.revenue}), 0)::text`,
    })
    .from(referralsTable)
    .where(and(eq(referralsTable.organizationId, orgId), inArray(referralsTable.month, months)))
    .groupBy(referralsTable.userId);
  const ownerRevenueMap = new Map(ownerRevenue.map((o) => [o.userId, o]));

  // The sources worth a call: tracked, and nothing logged in the window.
  const neglected = await db
    .select({
      id: referralSourcesTable.id,
      companyId: referralSourcesTable.companyId,
      companyName: companiesTable.name,
      status: referralSourcesTable.status,
      ownerName: usersTable.name,
      lastVisitAt: sql<Date | null>`max(${visitsTable.visitedAt})`,
    })
    .from(referralSourcesTable)
    .innerJoin(companiesTable, eq(companiesTable.id, referralSourcesTable.companyId))
    .leftJoin(usersTable, eq(usersTable.id, referralSourcesTable.ownerUserId))
    .leftJoin(visitsTable, and(
      eq(visitsTable.companyId, referralSourcesTable.companyId),
      eq(visitsTable.organizationId, orgId),
    ))
    .where(eq(referralSourcesTable.organizationId, orgId))
    .groupBy(referralSourcesTable.id, companiesTable.name, usersTable.name)
    .having(sql`max(${visitsTable.visitedAt}) is null or max(${visitsTable.visitedAt}) < ${since}`)
    .orderBy(asc(companiesTable.name))
    .limit(25);

  res.json({
    months: months.map((month) => ({
      month,
      visits: visitMap.get(month) ?? 0,
      patients: referralMap.get(month)?.patients ?? 0,
      revenue: Number(referralMap.get(month)?.revenue ?? 0),
      sources: referralMap.get(month)?.sources ?? 0,
    })),
    owners: byOwner.map((o) => ({
      userId: o.ownerUserId,
      name: o.ownerName ?? "Unassigned",
      sources: o.sources,
      activeSources: o.active,
      visits: o.ownerUserId ? ownerVisitMap.get(o.ownerUserId) ?? 0 : 0,
      patients: o.ownerUserId ? ownerRevenueMap.get(o.ownerUserId)?.patients ?? 0 : 0,
      revenue: o.ownerUserId ? Number(ownerRevenueMap.get(o.ownerUserId)?.revenue ?? 0) : 0,
    })),
    needsAttention: neglected.map((n) => ({
      id: n.id,
      companyId: n.companyId,
      companyName: n.companyName,
      status: n.status,
      ownerName: n.ownerName,
      lastVisitAt: n.lastVisitAt ? new Date(n.lastVisitAt).toISOString() : null,
    })),
    windowMonths,
  });
});

export default router;
