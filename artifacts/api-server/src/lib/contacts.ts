import {
  db,
  companiesTable,
  consentsTable,
  contactsTable,
  eventsTable,
  guestsTable,
} from "@workspace/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { logger } from "./logger";

/**
 * Shared people and practices.
 *
 * A guest row belongs to one event. The person behind it is a contact, shared
 * by every module in the organization, so someone who attends five events is
 * one person with one history and one subscription state. Email is the
 * identity: lower-cased and unique within the organization.
 */

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Lower-case, strip punctuation and collapse spaces, so "Smith Dental." == "smith dental". */
export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Finds or creates a company by name. Returns null for a blank name. */
export async function findOrCreateCompany(organizationId: number, name: string | null | undefined): Promise<number | null> {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return null;
  const normalizedName = normalizeCompanyName(trimmed);
  if (!normalizedName) return null;

  const [existing] = await db
    .select({ id: companiesTable.id })
    .from(companiesTable)
    .where(and(eq(companiesTable.organizationId, organizationId), eq(companiesTable.normalizedName, normalizedName)))
    .limit(1);
  if (existing) return existing.id;

  const [created] = await db
    .insert(companiesTable)
    .values({ organizationId, name: trimmed, normalizedName })
    .onConflictDoNothing({ target: [companiesTable.organizationId, companiesTable.normalizedName] })
    .returning({ id: companiesTable.id });
  if (created) return created.id;

  // Lost a race with a concurrent insert; the row exists now.
  const [raced] = await db
    .select({ id: companiesTable.id })
    .from(companiesTable)
    .where(and(eq(companiesTable.organizationId, organizationId), eq(companiesTable.normalizedName, normalizedName)))
    .limit(1);
  return raced?.id ?? null;
}

export interface ContactDetails {
  email: string;
  name?: string | null;
  phone?: string | null;
  specialty?: string | null;
  /** Practice or employer; becomes a company record. */
  company?: string | null;
}

/**
 * Finds or creates the contact for a person, and fills in details we did not
 * have before. Existing values are never overwritten: the contact record is
 * the organization's own, and a thin CSV row must not blank out a phone
 * number someone typed in.
 */
export async function findOrCreateContact(organizationId: number, details: ContactDetails): Promise<number | null> {
  const email = normalizeEmail(details.email ?? "");
  if (!email || !email.includes("@")) return null;

  const companyId = await findOrCreateCompany(organizationId, details.company);
  const name = (details.name ?? "").trim() || email;

  const [existing] = await db
    .select()
    .from(contactsTable)
    .where(and(eq(contactsTable.organizationId, organizationId), eq(contactsTable.email, email)))
    .limit(1);

  if (existing) {
    const fill: Record<string, unknown> = { lastSeenAt: new Date() };
    if (!existing.phone && details.phone) fill.phone = details.phone;
    if (!existing.specialty && details.specialty) fill.specialty = details.specialty;
    if (!existing.companyId && companyId) fill.companyId = companyId;
    // A real name replaces a placeholder that is just the address.
    if (existing.name === existing.email && name !== email) fill.name = name;
    await db.update(contactsTable).set(fill).where(eq(contactsTable.id, existing.id));
    return existing.id;
  }

  const [created] = await db
    .insert(contactsTable)
    .values({
      organizationId,
      companyId,
      email,
      name,
      phone: details.phone ?? null,
      specialty: details.specialty ?? null,
    })
    .onConflictDoNothing({ target: [contactsTable.organizationId, contactsTable.email] })
    .returning({ id: contactsTable.id });
  if (created) return created.id;

  const [raced] = await db
    .select({ id: contactsTable.id })
    .from(contactsTable)
    .where(and(eq(contactsTable.organizationId, organizationId), eq(contactsTable.email, email)))
    .limit(1);
  return raced?.id ?? null;
}

/**
 * Links guest rows to their contacts, creating the contacts as needed.
 * Call it after writing guests; a failure is logged rather than thrown, since
 * losing the link must not lose the guest.
 */
export async function linkGuestsToContacts(
  organizationId: number,
  guests: { id: number; email: string; name?: string | null; phone?: string | null; specialty?: string | null; company?: string | null; practiceName?: string | null; optInFuture?: boolean | null }[],
): Promise<void> {
  for (const guest of guests) {
    try {
      const contactId = await findOrCreateContact(organizationId, {
        email: guest.email,
        name: guest.name,
        phone: guest.phone,
        specialty: guest.specialty,
        company: guest.practiceName || guest.company,
      });
      if (!contactId) continue;
      await db.update(guestsTable).set({ contactId }).where(eq(guestsTable.id, guest.id));
      if (guest.optInFuture) {
        await recordConsent(organizationId, contactId, "email", "subscribed", "rsvp_opt_in");
      }
    } catch (err) {
      logger.error({ err, guestId: guest.id, organizationId }, "Failed to link guest to a contact");
    }
  }
}

export type ConsentStatus = "subscribed" | "unsubscribed" | "pending";

/** Records the current consent for a contact on a channel, with its source. */
export async function recordConsent(
  organizationId: number,
  contactId: number,
  channel: string,
  status: ConsentStatus,
  source: string,
): Promise<void> {
  const now = new Date();
  await db
    .insert(consentsTable)
    .values({
      organizationId,
      contactId,
      channel,
      status,
      source,
      subscribedAt: status === "subscribed" ? now : null,
      unsubscribedAt: status === "unsubscribed" ? now : null,
    })
    .onConflictDoUpdate({
      target: [consentsTable.contactId, consentsTable.channel],
      set: {
        status,
        source,
        ...(status === "subscribed" ? { subscribedAt: now } : {}),
        ...(status === "unsubscribed" ? { unsubscribedAt: now } : {}),
      },
    });
}

/**
 * The email addresses in this organization that have unsubscribed. Addresses,
 * not contact ids, because the send paths work from guest rows — including
 * older ones whose contact link the backfill has not reached yet.
 */
export async function unsubscribedEmails(organizationId: number, channel = "email"): Promise<Set<string>> {
  const rows = await db
    .select({ email: contactsTable.email })
    .from(consentsTable)
    .innerJoin(contactsTable, eq(consentsTable.contactId, contactsTable.id))
    .where(and(
      eq(consentsTable.organizationId, organizationId),
      eq(consentsTable.channel, channel),
      eq(consentsTable.status, "unsubscribed"),
    ));
  return new Set(rows.map((r) => r.email));
}

/**
 * Drops recipients who have unsubscribed. Every path that emails guests runs
 * through this, so unsubscribing once holds across every event and module.
 */
export async function filterByConsent<T extends { email: string }>(
  organizationId: number,
  recipients: T[],
  channel = "email",
): Promise<{ allowed: T[]; suppressed: T[] }> {
  if (recipients.length === 0) return { allowed: [], suppressed: [] };
  const blocked = await unsubscribedEmails(organizationId, channel);
  if (blocked.size === 0) return { allowed: recipients, suppressed: [] };
  const allowed: T[] = [];
  const suppressed: T[] = [];
  for (const r of recipients) {
    (blocked.has(normalizeEmail(r.email)) ? suppressed : allowed).push(r);
  }
  return { allowed, suppressed };
}

/**
 * Builds contacts from guest rows that have none. Needed once, for data
 * written before contacts existed; also repairs a link that failed at the
 * time. Bounded per run so a large backlog cannot stall startup.
 */
export async function backfillContactsFromGuests(limit = 2000): Promise<number> {
  const rows = await db
    .select({
      id: guestsTable.id,
      email: guestsTable.email,
      name: guestsTable.name,
      phone: guestsTable.phone,
      specialty: guestsTable.specialty,
      company: guestsTable.company,
      practiceName: guestsTable.practiceName,
      optInFuture: guestsTable.optInFuture,
      organizationId: eventsTable.organizationId,
    })
    .from(guestsTable)
    .innerJoin(eventsTable, eq(guestsTable.eventId, eventsTable.id))
    .where(isNull(guestsTable.contactId))
    .limit(limit);

  const byOrg = new Map<number, typeof rows>();
  for (const row of rows) {
    const list = byOrg.get(row.organizationId) ?? [];
    list.push(row);
    byOrg.set(row.organizationId, list);
  }
  for (const [organizationId, guests] of byOrg) {
    await linkGuestsToContacts(organizationId, guests);
  }
  return rows.length;
}

/** How many guest rows still have no contact. Used by the backfill script. */
export async function unlinkedGuestCount(): Promise<number> {
  const [row] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(guestsTable)
    .where(isNull(guestsTable.contactId));
  return row?.c ?? 0;
}

/** Contacts by id, for routes that need to check they belong to the org. */
export async function contactsInOrg(organizationId: number, ids: number[]) {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(contactsTable)
    .where(and(eq(contactsTable.organizationId, organizationId), inArray(contactsTable.id, ids)));
}

/**
 * Unsubscribe tokens for a set of addresses, so a send can put a working
 * unsubscribe link in each message. Addresses with no contact yet are absent.
 */
export async function unsubscribeTokensByEmail(organizationId: number, emails: string[]): Promise<Map<string, string>> {
  const wanted = emails.map(normalizeEmail).filter(Boolean);
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ email: contactsTable.email, token: contactsTable.unsubscribeToken })
    .from(contactsTable)
    .where(and(eq(contactsTable.organizationId, organizationId), inArray(contactsTable.email, wanted)));
  return new Map(rows.map((r) => [r.email, r.token]));
}

/** Where an unsubscribe token is handled in the web app. */
export function unsubscribeUrl(baseUrl: string, token: string | undefined): string | null {
  if (!token) return null;
  return `${baseUrl.replace(/\/$/, "")}/unsubscribe/${token}`;
}
