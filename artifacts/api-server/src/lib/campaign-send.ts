import {
  db,
  contactsTable,
  eventsTable,
  guestsTable,
  organizationsTable,
  sendingDomainsTable,
} from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { sendEmail, unsubscribeBlock } from "./email";
import { filterByConsent, unsubscribeTokensByEmail, unsubscribeUrl } from "./contacts";
import { injectTracking } from "../routes/campaigns";

/**
 * Actually sending a campaign.
 *
 * This used to post one message to a placeholder address and report success,
 * so a campaign marked "sent to 40 recipients" had reached nobody. Everything
 * here exists to make that impossible: a real audience, consent applied, one
 * message per person, and a count that comes from what was delivered.
 */

export interface Recipient {
  email: string;
  name: string;
  /** Set for event audiences, so the RSVP link can be personalised. */
  rsvpToken?: string | null;
}

export type AudienceProblem = "NO_RECIPIENTS" | "TOO_MANY_RECIPIENTS";

/** Bulk sends are capped per send; the same ceiling the event path uses. */
export const MAX_RECIPIENTS = 500;

/**
 * Who a campaign goes to: the guests of its event, or — for a campaign not
 * tied to one — the organization's shared contact book.
 */
export async function resolveAudience(
  orgId: number,
  campaign: { eventId: number | null },
): Promise<Recipient[]> {
  if (campaign.eventId) {
    const guests = await db
      .select({ email: guestsTable.email, name: guestsTable.name, rsvpToken: guestsTable.rsvpToken })
      .from(guestsTable)
      .innerJoin(eventsTable, eq(eventsTable.id, guestsTable.eventId))
      .where(and(eq(guestsTable.eventId, campaign.eventId), eq(eventsTable.organizationId, orgId)));
    return dedupe(guests);
  }

  const contacts = await db
    .select({ email: contactsTable.email, name: contactsTable.name })
    .from(contactsTable)
    .where(eq(contactsTable.organizationId, orgId));
  return dedupe(contacts.map((c) => ({ ...c, rsvpToken: null })));
}

function dedupe(rows: Recipient[]): Recipient[] {
  const byEmail = new Map<string, Recipient>();
  for (const row of rows) {
    const key = row.email.toLowerCase();
    if (!byEmail.has(key)) byEmail.set(key, row);
  }
  return Array.from(byEmail.values());
}

export interface SendOutcome {
  sent: number;
  failed: number;
  suppressed: number;
  previewUrl?: string;
}

/**
 * Sends one campaign to one audience, one message per person.
 *
 * Consent is applied first: an unsubscribed person is suppressed, which is
 * not the same as a failure and is reported separately. Every message carries
 * that person's own unsubscribe link and the organization's postal address.
 */
export async function sendCampaignTo(opts: {
  orgId: number;
  campaign: {
    id: number; subject: string; htmlContent: string | null; textContent: string | null;
  };
  recipients: Recipient[];
  event?: { title: string; slug: string | null; startDate: Date } | null;
  appBaseUrl: string;
}): Promise<SendOutcome> {
  const { orgId, campaign, appBaseUrl } = opts;

  const consent = await filterByConsent(orgId, opts.recipients);
  const recipients = consent.allowed as Recipient[];
  const suppressed = consent.suppressed.length;
  if (recipients.length === 0) return { sent: 0, failed: 0, suppressed };

  const [org] = await db
    .select({ name: organizationsTable.name, postalAddress: organizationsTable.postalAddress })
    .from(organizationsTable)
    .where(eq(organizationsTable.id, orgId));

  const [sendingDomain] = await db
    .select()
    .from(sendingDomainsTable)
    .where(and(eq(sendingDomainsTable.organizationId, orgId), eq(sendingDomainsTable.status, "verified")));
  const fromOverride = sendingDomain
    ? { name: sendingDomain.fromName, email: sendingDomain.fromEmail }
    : undefined;

  const tokens = await unsubscribeTokensByEmail(orgId, recipients.map((r) => r.email));
  const eventDate = opts.event
    ? opts.event.startDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    : "";

  // Tracking is injected once, not per recipient: the pixel and link wrapper
  // are per campaign, and doing it in the loop would re-wrap already-wrapped
  // links for everyone after the first.
  const baseHtml = injectTracking(
    campaign.htmlContent ?? `<p>${campaign.textContent ?? ""}</p>`,
    campaign.id,
    appBaseUrl,
  );

  let sent = 0;
  let failed = 0;
  let previewUrl: string | undefined;

  for (const person of recipients) {
    const vars: Record<string, string> = {
      "guest.name": person.name,
      "guest.email": person.email,
      "contact.name": person.name,
      "event.title": opts.event?.title ?? "",
      "event.date": eventDate,
      // An event without a slug has no public page, so there is no link to
      // give — better empty than a URL that 404s.
      rsvpLink: opts.event?.slug && person.rsvpToken
        ? `${appBaseUrl}/e/${opts.event.slug}?t=${person.rsvpToken}`
        : "",
    };
    const personalize = (s: string) => s.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => vars[k] ?? "");

    const footer = unsubscribeBlock({
      url: unsubscribeUrl(appBaseUrl, tokens.get(person.email.toLowerCase())),
      orgName: org?.name,
      postalAddress: org?.postalAddress,
    });

    try {
      const result = await sendEmail({
        to: person.email,
        toName: person.name,
        subject: personalize(campaign.subject),
        html: personalize(baseHtml) + footer.html,
        text: campaign.textContent ? personalize(campaign.textContent) + footer.text : undefined,
        fromOverride,
        orgId,
      });
      sent += 1;
      if (!previewUrl && typeof result.previewUrl === "string") previewUrl = result.previewUrl;
    } catch {
      // One bad address must not stop the rest of the send.
      failed += 1;
    }
  }

  return { sent, failed, suppressed, previewUrl };
}
