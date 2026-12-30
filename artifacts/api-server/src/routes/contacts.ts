import { Router, type IRouter } from "express";
import {
  db,
  activityTable,
  companiesTable,
  consentsTable,
  contactsTable,
  eventsTable,
  guestsTable,
  organizationsTable,
} from "@workspace/db";
import { and, asc, desc, eq, ilike, or, sql } from "drizzle-orm";
import { z } from "zod";
import { findOrCreateCompany, recordConsent, normalizeEmail } from "../lib/contacts";

const router: IRouter = Router();

/**
 * Contacts and companies are platform core, not part of a module: every module
 * shares them, so they stay reachable whatever an organization is licensed
 * for. One person has one record and one history here.
 */

const orgIdOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);

function formatContact(row: {
  id: number; email: string; name: string; phone: string | null; specialty: string | null;
  title: string | null; notes: string | null; tags: string[]; companyId: number | null;
  lastSeenAt: Date; createdAt: Date;
}, extra: { companyName?: string | null; eventCount?: number; emailConsent?: string } = {}) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    phone: row.phone,
    specialty: row.specialty,
    title: row.title,
    notes: row.notes,
    tags: row.tags,
    companyId: row.companyId,
    companyName: extra.companyName ?? null,
    eventCount: extra.eventCount ?? 0,
    emailConsent: extra.emailConsent ?? "unknown",
    lastSeenAt: row.lastSeenAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

// GET /organizations/:orgId/contacts — the shared address book
router.get("/organizations/:orgId/contacts", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const { search, companyId, consent } = req.query as { search?: string; companyId?: string; consent?: string };
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? "100"), 10) || 100, 1), 200);
  const offset = Math.max(parseInt(String(req.query.offset ?? "0"), 10) || 0, 0);

  const filters = [eq(contactsTable.organizationId, orgId)];
  if (search?.trim()) {
    const term = `%${search.trim()}%`;
    filters.push(or(ilike(contactsTable.name, term), ilike(contactsTable.email, term))!);
  }
  if (companyId && Number.isFinite(Number(companyId))) {
    filters.push(eq(contactsTable.companyId, Number(companyId)));
  }
  if (consent === "unsubscribed" || consent === "subscribed") {
    filters.push(eq(consentsTable.status, consent));
  }

  const rows = await db
    .select({
      contact: contactsTable,
      companyName: companiesTable.name,
      emailConsent: consentsTable.status,
      eventCount: sql<number>`(select count(*)::int from guests g where g.contact_id = ${contactsTable.id})`,
    })
    .from(contactsTable)
    .leftJoin(companiesTable, eq(contactsTable.companyId, companiesTable.id))
    .leftJoin(consentsTable, and(eq(consentsTable.contactId, contactsTable.id), eq(consentsTable.channel, "email")))
    .where(and(...filters))
    .orderBy(desc(contactsTable.lastSeenAt))
    .limit(limit)
    .offset(offset);

  const [total] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(contactsTable)
    .where(eq(contactsTable.organizationId, orgId));

  res.json({
    contacts: rows.map((r) => formatContact(r.contact, {
      companyName: r.companyName,
      eventCount: r.eventCount,
      emailConsent: r.emailConsent ?? "unknown",
    })),
    total: total?.c ?? 0,
    limit,
    offset,
  });
});

// GET /organizations/:orgId/contacts/:contactId — one person, one history
router.get("/organizations/:orgId/contacts/:contactId", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const contactId = parseInt(String(req.params.contactId), 10);

  const [row] = await db
    .select({ contact: contactsTable, companyName: companiesTable.name })
    .from(contactsTable)
    .leftJoin(companiesTable, eq(contactsTable.companyId, companiesTable.id))
    .where(and(eq(contactsTable.id, contactId), eq(contactsTable.organizationId, orgId)));
  if (!row) { res.status(404).json({ error: "Contact not found" }); return; }

  // Every event this person has been a guest of, newest first. This is the
  // single history the shared contact exists for.
  const events = await db
    .select({
      guestId: guestsTable.id,
      eventId: eventsTable.id,
      title: eventsTable.title,
      startDate: eventsTable.startDate,
      eventStatus: eventsTable.status,
      rsvp: guestsTable.status,
      invitedAt: guestsTable.invitedAt,
      respondedAt: guestsTable.respondedAt,
    })
    .from(guestsTable)
    .innerJoin(eventsTable, eq(guestsTable.eventId, eventsTable.id))
    .where(and(eq(guestsTable.contactId, contactId), eq(eventsTable.organizationId, orgId)))
    .orderBy(desc(eventsTable.startDate));

  const consents = await db
    .select({ channel: consentsTable.channel, status: consentsTable.status, source: consentsTable.source, updatedAt: consentsTable.updatedAt })
    .from(consentsTable)
    .where(eq(consentsTable.contactId, contactId));

  res.json({
    ...formatContact(row.contact, {
      companyName: row.companyName,
      eventCount: events.length,
      emailConsent: consents.find((c) => c.channel === "email")?.status ?? "unknown",
    }),
    history: events.map((e) => ({
      guestId: e.guestId,
      eventId: e.eventId,
      eventTitle: e.title,
      eventStatus: e.eventStatus,
      startDate: e.startDate.toISOString(),
      rsvp: e.rsvp,
      invitedAt: e.invitedAt?.toISOString() ?? null,
      respondedAt: e.respondedAt?.toISOString() ?? null,
    })),
    stats: {
      events: events.length,
      confirmed: events.filter((e) => e.rsvp === "confirmed").length,
      declined: events.filter((e) => e.rsvp === "declined").length,
    },
    consents: consents.map((c) => ({ ...c, updatedAt: c.updatedAt.toISOString() })),
  });
});

const updateContactBody = z.object({
  name: z.string().min(1).max(200).optional(),
  phone: z.string().max(50).nullable().optional(),
  specialty: z.string().max(100).nullable().optional(),
  title: z.string().max(100).nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
  tags: z.array(z.string().max(50)).max(50).optional(),
  // A name, not an id: the company is found or created.
  company: z.string().max(200).nullable().optional(),
});

router.put("/organizations/:orgId/contacts/:contactId", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const contactId = parseInt(String(req.params.contactId), 10);
  const parsed = updateContactBody.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const { company, ...fields } = parsed.data;
  const updates: Record<string, unknown> = { ...fields };
  if (company !== undefined) {
    updates.companyId = company === null ? null : await findOrCreateCompany(orgId, company);
  }

  const [updated] = await db
    .update(contactsTable)
    .set(updates)
    .where(and(eq(contactsTable.id, contactId), eq(contactsTable.organizationId, orgId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Contact not found" }); return; }

  const [companyRow] = updated.companyId
    ? await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, updated.companyId))
    : [];
  res.json(formatContact(updated, { companyName: companyRow?.name ?? null }));
});

const consentBody = z.object({
  channel: z.enum(["email", "sms"]).default("email"),
  status: z.enum(["subscribed", "unsubscribed", "pending"]),
});

// Recording consent the organization was given elsewhere — on the phone, on
// paper, or a request to stop. The source says it came from a person here.
router.put("/organizations/:orgId/contacts/:contactId/consent", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const contactId = parseInt(String(req.params.contactId), 10);
  const parsed = consentBody.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [contact] = await db
    .select({ id: contactsTable.id, name: contactsTable.name })
    .from(contactsTable)
    .where(and(eq(contactsTable.id, contactId), eq(contactsTable.organizationId, orgId)));
  if (!contact) { res.status(404).json({ error: "Contact not found" }); return; }

  await recordConsent(orgId, contactId, parsed.data.channel, parsed.data.status, "manual");
  await db.insert(activityTable).values({
    organizationId: orgId,
    type: "consent_changed",
    title: "Consent updated",
    description: `${contact.name} is now ${parsed.data.status} for ${parsed.data.channel}`,
    entityId: contactId,
    entityType: "contact",
  });

  res.json({ contactId, channel: parsed.data.channel, status: parsed.data.status });
});

// GET /organizations/:orgId/companies — practices, with how many people each has
router.get("/organizations/:orgId/companies", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const rows = await db
    .select({
      id: companiesTable.id,
      name: companiesTable.name,
      website: companiesTable.website,
      phone: companiesTable.phone,
      contactCount: sql<number>`(select count(*)::int from contacts c where c.company_id = ${companiesTable.id})`,
      createdAt: companiesTable.createdAt,
    })
    .from(companiesTable)
    .where(eq(companiesTable.organizationId, orgId))
    .orderBy(asc(companiesTable.name));
  res.json({ companies: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
});

// --- Public unsubscribe (no auth: reached from a link in an email) ---------

async function contactByToken(token: string) {
  const [row] = await db
    .select({
      contactId: contactsTable.id,
      organizationId: contactsTable.organizationId,
      email: contactsTable.email,
      name: contactsTable.name,
      orgName: organizationsTable.name,
    })
    .from(contactsTable)
    .innerJoin(organizationsTable, eq(contactsTable.organizationId, organizationsTable.id))
    .where(eq(contactsTable.unsubscribeToken, token))
    .limit(1);
  return row;
}

router.get("/public/unsubscribe/:token", async (req, res): Promise<void> => {
  const row = await contactByToken(String(req.params.token));
  if (!row) { res.status(404).json({ error: "This unsubscribe link is not valid." }); return; }
  const [consent] = await db
    .select({ status: consentsTable.status })
    .from(consentsTable)
    .where(and(eq(consentsTable.contactId, row.contactId), eq(consentsTable.channel, "email")));
  // The address is shown so the person can see which one they are stopping;
  // the token is the only identifier, so nothing else is exposed.
  res.json({ email: row.email, name: row.name, organization: row.orgName, status: consent?.status ?? "subscribed" });
});

router.post("/public/unsubscribe/:token", async (req, res): Promise<void> => {
  const row = await contactByToken(String(req.params.token));
  if (!row) { res.status(404).json({ error: "This unsubscribe link is not valid." }); return; }
  const resubscribe = (req.body as { resubscribe?: boolean } | undefined)?.resubscribe === true;

  await recordConsent(
    row.organizationId,
    row.contactId,
    "email",
    resubscribe ? "subscribed" : "unsubscribed",
    "unsubscribe_link",
  );
  await db.insert(activityTable).values({
    organizationId: row.organizationId,
    type: "consent_changed",
    title: resubscribe ? "Resubscribed" : "Unsubscribed",
    description: `${normalizeEmail(row.email)} ${resubscribe ? "resubscribed to" : "unsubscribed from"} email`,
    entityId: row.contactId,
    entityType: "contact",
  });

  res.json({ email: row.email, organization: row.orgName, status: resubscribe ? "subscribed" : "unsubscribed" });
});

export default router;
