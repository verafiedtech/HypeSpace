import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/auth-provider";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface ReferralSourceRow {
  id: number;
  companyId: number;
  companyName: string;
  address: string | null;
  city: string | null;
  category: string | null;
  phone: string | null;
  status: string;
  ownerUserId: number | null;
  ownerName: string | null;
  territory: string | null;
  notes: string | null;
  visitCount: number;
  lastVisitAt: string | null;
  patients: number;
  revenue: number;
  firstReferredAt: string | null;
  createdAt: string;
}

export interface ReferralSourceDetail extends ReferralSourceRow {
  company: {
    id: number; name: string; website: string | null; address: string | null;
    city: string | null; region: string | null; postalCode: string | null;
    category: string | null; phone: string | null;
  };
  visits: {
    id: number; kind: string; outcome: string; notes: string | null;
    visitedAt: string; userName: string | null; contactId: number | null; contactName: string | null;
  }[];
  months: { month: string; patients: number; revenue: number; notes: string | null }[];
  people: { id: number; name: string; email: string; title: string | null; specialty: string | null }[];
}

export interface VisitRow {
  id: number;
  companyId: number;
  companyName: string;
  contactId: number | null;
  contactName: string | null;
  userId: number;
  userName: string | null;
  kind: string;
  outcome: string;
  notes: string | null;
  visitedAt: string;
}

export interface TerritoryReport {
  months: { month: string; visits: number; patients: number; revenue: number; sources: number }[];
  owners: {
    userId: number | null; name: string; sources: number; activeSources: number;
    visits: number; patients: number; revenue: number;
  }[];
  needsAttention: {
    id: number; companyId: number; companyName: string; status: string;
    ownerName: string | null; lastVisitAt: string | null;
  }[];
  windowMonths: number;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, { credentials: "include" });
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json() as Promise<T>;
}

async function send<T>(method: string, path: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(data?.message ?? data?.error ?? `Request failed: ${res.status}`);
  return data as T;
}

export function useReferralSources(params: { search?: string; status?: string } = {}) {
  const { activeOrgId } = useAuth();
  const query = new URLSearchParams({ limit: "200" });
  if (params.search) query.set("search", params.search);
  if (params.status && params.status !== "all") query.set("status", params.status);
  return useQuery({
    queryKey: ["referral-sources", activeOrgId, params.search ?? "", params.status ?? "all"],
    enabled: activeOrgId > 0,
    queryFn: () =>
      get<{ sources: ReferralSourceRow[]; total: number }>(
        `/organizations/${activeOrgId}/referral-sources?${query.toString()}`,
      ),
  });
}

export function useReferralSource(id: number) {
  const { activeOrgId } = useAuth();
  return useQuery({
    queryKey: ["referral-source", activeOrgId, id],
    enabled: activeOrgId > 0 && id > 0,
    queryFn: () => get<ReferralSourceDetail>(`/organizations/${activeOrgId}/referral-sources/${id}`),
  });
}

export function useAddReferralSource() {
  const { activeOrgId } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { companyName: string; category?: string; city?: string; phone?: string; territory?: string }) =>
      send<ReferralSourceRow>("POST", `/organizations/${activeOrgId}/referral-sources`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["referral-sources", activeOrgId] });
      qc.invalidateQueries({ queryKey: ["territory", activeOrgId] });
    },
  });
}

export function useUpdateReferralSource(id: number) {
  const { activeOrgId } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { status?: string; territory?: string | null; notes?: string | null; ownerUserId?: number | null }) =>
      send<ReferralSourceRow>("PUT", `/organizations/${activeOrgId}/referral-sources/${id}`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["referral-source", activeOrgId, id] });
      qc.invalidateQueries({ queryKey: ["referral-sources", activeOrgId] });
    },
  });
}

export function useVisits(params: { companyId?: number } = {}) {
  const { activeOrgId } = useAuth();
  const query = new URLSearchParams({ limit: "100" });
  if (params.companyId) query.set("companyId", String(params.companyId));
  return useQuery({
    queryKey: ["visits", activeOrgId, params.companyId ?? 0],
    enabled: activeOrgId > 0,
    queryFn: () => get<{ visits: VisitRow[]; total: number }>(`/organizations/${activeOrgId}/visits?${query.toString()}`),
  });
}

export function useLogVisit() {
  const { activeOrgId } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { companyId: number; contactId?: number | null; kind?: string; outcome?: string; notes?: string }) =>
      send<VisitRow>("POST", `/organizations/${activeOrgId}/visits`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["visits", activeOrgId] });
      qc.invalidateQueries({ queryKey: ["referral-source", activeOrgId] });
      qc.invalidateQueries({ queryKey: ["referral-sources", activeOrgId] });
      qc.invalidateQueries({ queryKey: ["territory", activeOrgId] });
    },
  });
}

export function useRecordReferral() {
  const { activeOrgId } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { companyId: number; month: string; patients: number; revenue?: number; notes?: string | null }) =>
      send<unknown>("PUT", `/organizations/${activeOrgId}/referrals`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["referral-source", activeOrgId] });
      qc.invalidateQueries({ queryKey: ["referral-sources", activeOrgId] });
      qc.invalidateQueries({ queryKey: ["territory", activeOrgId] });
    },
  });
}

export function useTerritory(months = 6) {
  const { activeOrgId } = useAuth();
  return useQuery({
    queryKey: ["territory", activeOrgId, months],
    enabled: activeOrgId > 0,
    queryFn: () => get<TerritoryReport>(`/organizations/${activeOrgId}/territory?months=${months}`),
  });
}
