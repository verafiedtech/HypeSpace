import { useState } from "react";
import { Link } from "wouter";
import { ClipboardList, ExternalLink } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useOrders } from "@/hooks/use-inventory";

const money = (n: number) => n.toLocaleString(undefined, { style: "currency", currency: "USD" });

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  placed: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300",
  received: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
  cancelled: "bg-muted text-muted-foreground line-through",
};

const FILTERS = ["draft", "placed", "received", "all"];

/** Orders, drafts first — the list the product built while nobody watched. */
export default function OrderList() {
  const [status, setStatus] = useState("draft");
  const { data, isLoading, isError } = useOrders(status);

  return (
    <AppLayout>
      <div className="mb-6">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <ClipboardList className="h-6 w-6 text-primary" /> Orders
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Drafts build themselves as stock runs low. Check one over, then place it.
        </p>
      </div>

      <div className="mb-4 flex gap-1 flex-wrap">
        {FILTERS.map((f) => (
          <Button key={f} size="sm" variant={status === f ? "default" : "outline"} onClick={() => setStatus(f)} className="capitalize">
            {f}
          </Button>
        ))}
      </div>

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
      ) : isError ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load orders.</CardContent></Card>
      ) : data!.orders.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            {status === "draft"
              ? "Nothing needs ordering. A draft appears here the moment an item falls to its reorder point."
              : `No ${status === "all" ? "" : status} orders.`}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {data!.orders.map((o) => (
            <Link key={o.id} href={`/orders/${o.id}`}>
              <Card className="hover:border-primary/50 transition-colors cursor-pointer">
                <CardContent className="p-4 flex items-center justify-between gap-4 flex-wrap">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium truncate">{o.supplierName ?? "No supplier"}</span>
                      <Badge variant="secondary" className={STATUS_STYLE[o.status] ?? ""}>{o.status}</Badge>
                      {o.accountNumber && (
                        <span className="text-xs text-muted-foreground">acct {o.accountNumber}</span>
                      )}
                    </div>
                    <div className="text-sm text-muted-foreground mt-0.5">
                      {o.lineCount} {o.lineCount === 1 ? "item" : "items"}
                      {o.placedAt ? ` · placed ${new Date(o.placedAt).toLocaleDateString()}${o.placedByName ? ` by ${o.placedByName}` : ""}` : ""}
                      {o.receivedAt ? ` · received ${new Date(o.receivedAt).toLocaleDateString()}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 shrink-0">
                    {o.orderUrl && o.status === "draft" && (
                      <span className="text-xs text-muted-foreground flex items-center gap-1">
                        <ExternalLink className="h-3 w-3" /> portal
                      </span>
                    )}
                    <div className="text-right">
                      <div className="font-medium">{money(o.total)}</div>
                      <div className="text-xs text-muted-foreground">estimated</div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </AppLayout>
  );
}
