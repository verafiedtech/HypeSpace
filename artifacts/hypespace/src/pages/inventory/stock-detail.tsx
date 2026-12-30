import { useState } from "react";
import { Link, useRoute } from "wouter";
import { ArrowLeft, Boxes, History } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useRecordMovement, useStockItem } from "@/hooks/use-inventory";

const TYPE_LABEL: Record<string, string> = {
  use: "Used", receive: "Received", adjust: "Counted", waste: "Wasted",
};

/** One bin: what is in it, and everything that has happened to it. */
export default function StockDetail() {
  const [, params] = useRoute("/stock/:id");
  const id = Number(params?.id ?? 0);
  const { data, isLoading, isError } = useStockItem(id);
  const move = useRecordMovement();
  const { toast } = useToast();
  const [count, setCount] = useState("");
  const [note, setNote] = useState("");

  if (isLoading) return <AppLayout><Skeleton className="h-64 w-full" /></AppLayout>;
  if (isError || !data) {
    return (
      <AppLayout>
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load this item.</CardContent></Card>
      </AppLayout>
    );
  }

  const record = async (type: "use" | "receive" | "waste", quantity: number) => {
    try {
      const res = await move.mutateAsync({ itemId: id, type, quantity, note: note.trim() || null });
      setNote("");
      if (res.reorder) {
        toast({
          title: "Added to an order",
          description: `${res.reorder.quantityOrdered} queued with ${res.item.supplierName ?? "the supplier"}.`,
        });
      }
    } catch (err) {
      toast({
        title: "Could not record that",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const recount = async () => {
    if (count === "") return;
    try {
      await move.mutateAsync({ itemId: id, type: "adjust", countedQuantity: Number(count), note: note.trim() || null });
      toast({ title: "Count recorded" });
      setCount("");
      setNote("");
    } catch (err) {
      toast({
        title: "Could not record the count",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  return (
    <AppLayout>
      <Link href="/stock">
        <Button variant="ghost" size="sm" className="mb-4"><ArrowLeft className="h-4 w-4 mr-1" /> All stock</Button>
      </Link>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-xl">
                <Boxes className="h-5 w-5 text-primary" /> {data.name}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="flex items-baseline gap-3">
                <span className="text-4xl font-bold">{data.quantityOnHand}</span>
                <span className="text-muted-foreground">{data.unit} in bin {data.binNumber}</span>
                {data.needsReorder && (
                  <Badge variant="secondary" className="bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                    on order
                  </Badge>
                )}
              </div>
              <div className="pt-3 border-t grid grid-cols-2 gap-3">
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Reorder at</div>
                  <div className="mt-0.5">{data.minQuantity}</div>
                </div>
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Full level</div>
                  <div className="mt-0.5">{data.maxQuantity ?? "—"}</div>
                </div>
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Supplier</div>
                  <div className="mt-0.5">{data.supplierName ?? "None"}</div>
                </div>
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Cost</div>
                  <div className="mt-0.5">
                    {data.cost.toLocaleString(undefined, { style: "currency", currency: "USD" })}
                  </div>
                </div>
              </div>
              {(data.sku || data.supplierSku) && (
                <div className="pt-3 border-t text-muted-foreground">
                  {data.sku && <div>SKU {data.sku}</div>}
                  {data.supplierSku && <div>Supplier code {data.supplierSku}</div>}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Record a change</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div>
                <Label htmlFor="note">Note (optional)</Label>
                <Input id="note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why" />
              </div>
              <div className="flex gap-2 flex-wrap">
                <Button size="sm" variant="outline" disabled={move.isPending || data.quantityOnHand === 0} onClick={() => record("use", 1)}>
                  Used one
                </Button>
                <Button size="sm" variant="outline" disabled={move.isPending} onClick={() => record("receive", 1)}>
                  Received one
                </Button>
                <Button size="sm" variant="outline" disabled={move.isPending || data.quantityOnHand === 0} onClick={() => record("waste", 1)}>
                  Wasted one
                </Button>
              </div>
              <div className="pt-3 border-t">
                <Label htmlFor="count">Counted the bin</Label>
                <div className="flex gap-2 mt-1">
                  <Input
                    id="count" type="number" min="0" value={count}
                    onChange={(e) => setCount(e.target.value)} placeholder="How many are actually there"
                  />
                  <Button onClick={recount} disabled={move.isPending || count === ""}>Record</Button>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  A count is recorded as a correction, so the history shows what changed and why.
                </p>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="lg:col-span-2">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4 text-primary" /> History
              </CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {data.movements.length === 0 ? (
                <p className="text-muted-foreground">Nothing recorded against this bin yet.</p>
              ) : (
                <ul className="divide-y">
                  {data.movements.map((m) => (
                    <li key={m.id} className="py-2.5 flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium">{TYPE_LABEL[m.type] ?? m.type}</span>
                          <span className={m.quantityChange < 0 ? "text-red-600 dark:text-red-400" : "text-green-700 dark:text-green-400"}>
                            {m.quantityChange > 0 ? "+" : ""}{m.quantityChange}
                          </span>
                          <span className="text-muted-foreground">→ {m.newBalance} left</span>
                        </div>
                        {m.note && <p className="text-muted-foreground mt-0.5">{m.note}</p>}
                      </div>
                      <div className="text-right text-xs text-muted-foreground shrink-0">
                        <div>{new Date(m.createdAt).toLocaleString()}</div>
                        <div>{m.userName ?? ""}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppLayout>
  );
}
