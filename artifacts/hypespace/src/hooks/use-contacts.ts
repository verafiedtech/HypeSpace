import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth-provider";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface ContactRow {
  id: number;
  email: string;
  name: string;
  phone: string | null;
  specialty: string | null;
  title: string | null;
  notes: string | null;
  tags: string[];
  companyId: number | null;
  companyName: string | null;
  eventCount: number;
  emailConsent: string;
  lastSeenAt: string;
  createdAt: string;
}

export interface ContactHistoryItem {
  guestId: number;
  eventId: number;
  eventTitle: string;
  eventStatus: string;
  startDate: string;
  rsvp: string;
  invitedAt: string | null;
  respondedAt: string | null;
}

export interface ContactDetail extends ContactRow {
  history: ContactHistoryItem[];
  stats: { events: number; confirmed: number; declined: number };
  consents: { channel: string; status: string; source: string; updatedAt: string }[];
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, { credentials: "include" });
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json() as Promise<T>;
}

/** The organization's shared address book. Platform core, not a module. */
export function useContacts(search: string) {
  const { activeOrgId } = useAuth();
  return useQuery({
    queryKey: ["contacts", activeOrgId, search],
    enabled: activeOrgId > 0,
    queryFn: () =>
      get<{ contacts: ContactRow[]; total: number }>(
        `/organizations/${activeOrgId}/contacts?limit=200${search ? `&search=${encodeURIComponent(search)}` : ""}`,
      ),
  });
}

/** One person: their details, their consent, and their history across events. */
export function useContact(contactId: number) {
  const { activeOrgId } = useAuth();
  return useQuery({
    queryKey: ["contact", activeOrgId, contactId],
    enabled: activeOrgId > 0 && Number.isFinite(contactId),
    queryFn: () => get<ContactDetail>(`/organizations/${activeOrgId}/contacts/${contactId}`),
  });
}

export async function setContactConsent(orgId: number, contactId: number, status: string): Promise<void> {
  const res = await fetch(`${BASE}/api/organizations/${orgId}/contacts/${contactId}/consent`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ channel: "email", status }),
  });
  if (!res.ok) throw new Error("Failed to update consent");
}
