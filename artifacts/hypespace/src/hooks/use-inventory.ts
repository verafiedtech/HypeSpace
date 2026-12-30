import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/auth-provider";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface StockItemRow {
  id: number;
  binNumber: number;
  name: string;
  sku: string | null;
  supplierSku: string | null;
  barcode: string | null;
  quantityOnHand: number;
  minQuantity: number;
  maxQuantity: number | null;
  unit: string;
  cost: number;
  expiryDate: string | null;
  supplierId: number | null;
  supplierName: string | null;
  locationId: number | null;
  locationName: string | null;
  needsReorder: boolean;
  archived: boolean;
  updatedAt: string;
}

export interface StockMovementRow {
  id: number;
  type: string;
  quantityChange: number;
  newBalance: number;
  note: string | null;
  createdAt: string;
  userName: string | null;
  itemName?: string;
  binNumber?: number;
  itemId?: number;
}

export interface StockItemDetail extends StockItemRow {
  movements: StockMovementRow[];
}

export interface SupplierRow {
  id: number;
  companyId: number;
  name: string;
  phone: string | null;
  website: string | null;
  accountNumber: string | null;
  orderUrl: string | null;
  repContactId: number | null;
  repName: string | null;
  repEmail: string | null;
  itemCount: number;
}

export interface OrderRow {
  id: number;
  supplierId: number | null;
  supplierName: string | null;
  orderUrl: string | null;
  accountNumber: string | null;
  status: string;
  placedAt: string | null;
  receivedAt: string | null;
  placedByName: string | null;
  createdAt: string;
  lineCount: number;
  total: number;
}

export interface OrderLine {
  id: number;
  itemId: number;
  name: string;
  binNumber: number;
  supplierSku: string | null;
  unit: string;
  quantityOnHand: number;
  quantityOrdered: number;
  quantityReceived: number;
  unitCost: number;
}

export interface OrderDetail extends Omit<OrderRow, "lineCount" | "placedByName"> {
  notes: string | null;
  lines: OrderLine[];
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, { credentials: "include" });
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json() as Promise<T>;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(data?.message ?? data?.error ?? `Request failed: ${res.status}`);
  return data as T;
}

/** Everything invalidated by a stock change, in one place. */
function useStockInvalidation() {
  const { activeOrgId } = useAuth();
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["stock-items", activeOrgId] });
    qc.invalidateQueries({ queryKey: ["stock-item", activeOrgId] });
    qc.invalidateQueries({ queryKey: ["orders", activeOrgId] });
    qc.invalidateQueries({ queryKey: ["order", activeOrgId] });
    qc.invalidateQueries({ queryKey: ["stock-movements", activeOrgId] });
  };
}

export function useStockItems(params: { search?: string; lowOnly?: boolean } = {}) {
  const { activeOrgId } = useAuth();
  const query = new URLSearchParams();
  if (params.search) query.set("search", params.search);
  if (params.lowOnly) query.set("lowOnly", "true");
  return useQuery({
    queryKey: ["stock-items", activeOrgId, params.search ?? "", params.lowOnly ?? false],
    enabled: activeOrgId > 0,
    queryFn: () =>
      get<{ items: StockItemRow[]; total: number; lowCount: number }>(
        `/organizations/${activeOrgId}/stock-items?${query.toString()}`,
      ),
  });
}

export function useStockItem(id: number) {
  const { activeOrgId } = useAuth();
  return useQuery({
    queryKey: ["stock-item", activeOrgId, id],
    enabled: activeOrgId > 0 && id > 0,
    queryFn: () => get<StockItemDetail>(`/organizations/${activeOrgId}/stock-items/${id}`),
  });
}

export function useAddStockItem() {
  const { activeOrgId } = useAuth();
  const invalidate = useStockInvalidation();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      send<StockItemRow>("POST", `/organizations/${activeOrgId}/stock-items`, body),
    onSuccess: invalidate,
  });
}

export function useUpdateStockItem(id: number) {
  const { activeOrgId } = useAuth();
  const invalidate = useStockInvalidation();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      send<StockItemRow>("PUT", `/organizations/${activeOrgId}/stock-items/${id}`, body),
    onSuccess: invalidate,
  });
}

export interface MovementResult {
  item: StockItemRow;
  movement: StockMovementRow;
  reorder: { purchaseOrderId: number; quantityOrdered: number } | null;
}

export function useRecordMovement() {
  const { activeOrgId } = useAuth();
  const invalidate = useStockInvalidation();
  return useMutation({
    mutationFn: (body: {
      itemId: number; type: "use" | "receive" | "adjust" | "waste";
      quantity?: number; countedQuantity?: number; note?: string | null;
    }) => send<MovementResult>("POST", `/organizations/${activeOrgId}/stock-movements`, body),
    onSuccess: invalidate,
  });
}

export function useSuppliers() {
  const { activeOrgId } = useAuth();
  return useQuery({
    queryKey: ["suppliers", activeOrgId],
    enabled: activeOrgId > 0,
    queryFn: () => get<{ suppliers: SupplierRow[] }>(`/organizations/${activeOrgId}/suppliers`),
  });
}

export function useAddSupplier() {
  const { activeOrgId } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; accountNumber?: string; orderUrl?: string; phone?: string }) =>
      send<SupplierRow>("POST", `/organizations/${activeOrgId}/suppliers`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["suppliers", activeOrgId] }),
  });
}

export function useOrders(status?: string) {
  const { activeOrgId } = useAuth();
  return useQuery({
    queryKey: ["orders", activeOrgId, status ?? "all"],
    enabled: activeOrgId > 0,
    queryFn: () =>
      get<{ orders: OrderRow[] }>(
        `/organizations/${activeOrgId}/purchase-orders${status && status !== "all" ? `?status=${status}` : ""}`,
      ),
  });
}

export function useOrder(id: number) {
  const { activeOrgId } = useAuth();
  return useQuery({
    queryKey: ["order", activeOrgId, id],
    enabled: activeOrgId > 0 && id > 0,
    queryFn: () => get<OrderDetail>(`/organizations/${activeOrgId}/purchase-orders/${id}`),
  });
}

export function useOrderActions(id: number) {
  const { activeOrgId } = useAuth();
  const invalidate = useStockInvalidation();
  const base = `/organizations/${activeOrgId}/purchase-orders/${id}`;

  const place = useMutation({
    mutationFn: () => send<{ status: string }>("POST", `${base}/place`),
    onSuccess: invalidate,
  });
  const receive = useMutation({
    mutationFn: (lines: { itemId: number; quantityReceived: number }[]) =>
      send<{ status: string; complete: boolean }>("POST", `${base}/receive`, { lines }),
    onSuccess: invalidate,
  });
  const cancel = useMutation({
    mutationFn: () => send<{ status: string }>("POST", `${base}/cancel`),
    onSuccess: invalidate,
  });
  const setLine = useMutation({
    mutationFn: (body: { itemId: number; quantityOrdered: number }) =>
      send<unknown>("PUT", `${base}/lines`, body),
    onSuccess: invalidate,
  });

  return { place, receive, cancel, setLine };
}
