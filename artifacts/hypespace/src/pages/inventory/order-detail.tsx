import { useState } from "react";
import { Link, useRoute } from "wouter";
import { ArrowLeft, ClipboardList, ExternalLink } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useOrder, useOrderActions } from "@/hooks/use-inventory";

const money = (n: number) => n.toLocaleString(undefined, { style: "currency", currency: "USD" });

/** One order: check it, place it, then book in what turns up. */
export default function OrderDetail() {
  const [, params] = useRoute("/orders/:id");
  const id = Number(params?.id ?? 0);
  const { data, isLoading, isError } = useOrder(id);
  const { place, receive, cancel, setLine } = useOrderActions(id);
  const { toast } = useToast();
  const [received, setReceived] = useState<Record<number, string>>({});

  if (isLoading) return <AppLayout><Skeleton className="h-64 w-full" /></AppLayout>;
  if (isError || !data) {
    return (
      <AppLayout>
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load this order.</CardContent></Card>
      </AppLayout>
    );
  }

  const run = async (fn: () => Promise<unknown>, success: string) => {
    try {
      await fn();
      toast({ title: success });
    } catch (err) {
      toast({
        title: "That did not work",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const bookIn = () => {
    const lines = data.lines
      .map((l) => ({ itemId: l.itemId, quantityReceived: Number(received[l.itemId] ?? 0) }))
      .filter((l) => l.quantityReceived > 0);
    if (lines.length === 0) {
      toast({ title: "Nothing to book in", description: "Enter how many of each arrived." });
      return;
    }
    run(async () => {
      const res = await receive.mutateAsync(lines);
      setReceived({});
      return res;
    }, "Delivery booked in");
  };

  const outstanding = data.lines.some((l) => l.quantityReceived < l.quantityOrdered);

  return (
    <AppLayout>
      <Link href="/orders">
        <Button variant="ghost" size="sm" className="mb-4"><ArrowLeft className="h-4 w-4 mr-1" /> All orders</Button>
      </Link>

      <Card className="mb-6">
        <CardHeader className="pb-3 flex-row items-start justify-between space-y-0 gap-4 flex-wrap">
          <div>
            <CardTitle className="flex items-center gap-2 text-xl">
              <ClipboardList className="h-5 w-5 text-primary" /> {data.supplierName ?? "No supplier"}
            </CardTitle>
            <div className="mt-1 flex items-center gap-2 text-sm text-muted-foreground flex-wrap">
              <Badge variant="secondary" className="capitalize">{data.status}</Badge>
              {data.accountNumber && <span>account {data.accountNumber}</span>}
              {data.placedAt && <span>placed {new Date(data.placedAt).toLocaleDateString()}</span>}
              {data.receivedAt && <span>received {new Date(data.receivedAt).toLocaleDateString()}</span>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {data.orderUrl && (
              <a href={data.orderUrl} target="_blank" rel="noreferrer noopener">
                <Button variant="outline" size="sm">
                  <ExternalLink className="h-4 w-4 mr-1" /> Supplier portal
                </Button>
              </a>
            )}
            {data.status === "draft" && (
              <>
                <Button size="sm" onClick={() => run(() => place.mutateAsync(), "Order placed")} disabled={place.isPending}>
                  Mark as placed
                </Button>
                <Button size="sm" variant="outline" onClick={() => run(() => cancel.mutateAsync(), "Order cancelled")} disabled={cancel.isPending}>
                  Cancel
                </Button>
              </>
            )}
            {data.status === "placed" && outstanding && (
              <Button size="sm" onClick={bookIn} disabled={receive.isPending}>
                {receive.isPending ? "Booking in…" : "Book in delivery"}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="text-sm">
          {data.lines.length === 0 ? (
            <p className="text-muted-foreground">Nothing on this order.</p>
          ) : (
            <table className="w-full">
              <thead className="text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="text-left py-1">Bin</th>
                  <th className="text-left">Item</th>
                  <th className="text-right">On hand</th>
                  <th className="text-right">Ordering</th>
                  <th className="text-right">Cost</th>
                  {data.status === "placed" && <th className="text-right w-36">Arrived</th>}
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 text-muted-foreground">{l.binNumber}</td>
                    <td className="py-2">
                      <Link href={`/stock/${l.itemId}`} className="hover:underline">{l.name}</Link>
                      {l.supplierSku && <span className="text-muted-foreground"> · {l.supplierSku}</span>}
                    </td>
                    <td className="py-2 text-right">{l.quantityOnHand}</td>
                    <td className="py-2 text-right">
                      {data.status === "draft" ? (
                        <Input
                          type="number" min="0" defaultValue={l.quantityOrdered} className="h-8 w-20 ml-auto text-right"
                          onBlur={(e) => {
                            const value = Number(e.target.value);
                            if (value !== l.quantityOrdered) {
                              run(() => setLine.mutateAsync({ itemId: l.itemId, quantityOrdered: value }), "Order updated");
                            }
                          }}
                        />
                      ) : (
                        <>
                          {l.quantityOrdered}
                          {l.quantityReceived > 0 && (
                            <span className="text-muted-foreground"> · {l.quantityReceived} in</span>
                          )}
                        </>
                      )}
                    </td>
                    <td className="py-2 text-right">{money(l.quantityOrdered * l.unitCost)}</td>
                    {data.status === "placed" && (
                      <td className="py-2 text-right">
                        <Input
                          type="number" min="0" className="h-8 w-24 ml-auto text-right"
                          value={received[l.itemId] ?? ""}
                          onChange={(e) => setReceived({ ...received, [l.itemId]: e.target.value })}
                          placeholder={String(Math.max(0, l.quantityOrdered - l.quantityReceived))}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t font-medium">
                  <td colSpan={4} className="py-2 text-right">Estimated total</td>
                  <td className="py-2 text-right">{money(data.total)}</td>
                  {data.status === "placed" && <td />}
                </tr>
              </tfoot>
            </table>
          )}
        </CardContent>
      </Card>
    </AppLayout>
  );
}
