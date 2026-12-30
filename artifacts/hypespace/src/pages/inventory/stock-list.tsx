import { useState } from "react";
import { Link } from "wouter";
import { Boxes, Search, Plus, Minus, AlertTriangle } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { useAddStockItem, useRecordMovement, useStockItems, useSuppliers } from "@/hooks/use-inventory";

/**
 * The daily screen: find a bin, take one off it, and let the order build
 * itself. Everything else about an item is one tap away on its own page.
 */
export default function StockList() {
  const [search, setSearch] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    binNumber: "", name: "", supplierId: "", quantityOnHand: "0", minQuantity: "0", maxQuantity: "", cost: "",
  });
  const { data, isLoading, isError } = useStockItems({ search, lowOnly });
  const { data: suppliers } = useSuppliers();
  const move = useRecordMovement();
  const add = useAddStockItem();
  const { toast } = useToast();

  const take = async (itemId: number, name: string, type: "use" | "receive") => {
    try {
      const res = await move.mutateAsync({ itemId, type, quantity: 1 });
      if (res.reorder) {
        toast({
          title: `${name} added to an order`,
          description: `Down to ${res.item.quantityOnHand}. ${res.reorder.quantityOrdered} queued with ${res.item.supplierName ?? "the supplier"}.`,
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

  const submit = async () => {
    try {
      await add.mutateAsync({
        binNumber: Number(form.binNumber),
        name: form.name.trim(),
        supplierId: form.supplierId ? Number(form.supplierId) : null,
        quantityOnHand: Number(form.quantityOnHand || 0),
        minQuantity: Number(form.minQuantity || 0),
        maxQuantity: form.maxQuantity ? Number(form.maxQuantity) : null,
        cost: form.cost ? Number(form.cost) : 0,
      });
      toast({ title: "Item added" });
      setForm({ binNumber: "", name: "", supplierId: "", quantityOnHand: "0", minQuantity: "0", maxQuantity: "", cost: "" });
      setOpen(false);
    } catch (err) {
      toast({
        title: "Could not add it",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  return (
    <AppLayout>
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Boxes className="h-6 w-6 text-primary" /> Stock
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {data ? `${data.total} items · ${data.lowCount} at or below their reorder point.` : "What is in each bin."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, SKU or barcode"
              className="pl-9"
            />
          </div>
          <Button variant={lowOnly ? "default" : "outline"} onClick={() => setLowOnly(!lowOnly)}>
            <AlertTriangle className="h-4 w-4 mr-1" /> Low
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button><Plus className="h-4 w-4 mr-1" /> Add item</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add an item</DialogTitle>
                <DialogDescription>
                  The bin number is how staff will find it. Set a reorder point and a full level, and
                  ordering takes care of itself.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <Label htmlFor="bin">Bin</Label>
                    <Input id="bin" type="number" value={form.binNumber} onChange={(e) => setForm({ ...form, binNumber: e.target.value })} />
                  </div>
                  <div className="col-span-2">
                    <Label htmlFor="name">Name</Label>
                    <Input id="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Composite A2" />
                  </div>
                </div>
                <div>
                  <Label htmlFor="supplier">Supplier</Label>
                  <select
                    id="supplier"
                    className="w-full h-9 rounded-md border bg-background px-3 text-sm"
                    value={form.supplierId}
                    onChange={(e) => setForm({ ...form, supplierId: e.target.value })}
                  >
                    <option value="">No supplier — will not reorder</option>
                    {suppliers?.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div className="grid grid-cols-4 gap-3">
                  <div>
                    <Label htmlFor="qty">On hand</Label>
                    <Input id="qty" type="number" value={form.quantityOnHand} onChange={(e) => setForm({ ...form, quantityOnHand: e.target.value })} />
                  </div>
                  <div>
                    <Label htmlFor="min">Reorder at</Label>
                    <Input id="min" type="number" value={form.minQuantity} onChange={(e) => setForm({ ...form, minQuantity: e.target.value })} />
                  </div>
                  <div>
                    <Label htmlFor="max">Full</Label>
                    <Input id="max" type="number" value={form.maxQuantity} onChange={(e) => setForm({ ...form, maxQuantity: e.target.value })} />
                  </div>
                  <div>
                    <Label htmlFor="cost">Cost</Label>
                    <Input id="cost" type="number" step="0.01" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} />
                  </div>
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
                <Button onClick={submit} disabled={add.isPending || !form.name.trim() || !form.binNumber}>
                  {add.isPending ? "Adding…" : "Add item"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : isError ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load stock.</CardContent></Card>
      ) : data!.items.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            {search || lowOnly
              ? "Nothing matches that."
              : "No items yet. Add a supplier first, then the items you keep in stock."}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {data!.items.map((item) => (
            <Card key={item.id} className={item.needsReorder ? "border-amber-300 dark:border-amber-800" : ""}>
              <CardContent className="p-3 flex items-center gap-4">
                <div className="w-14 shrink-0 text-center">
                  <div className="text-xs text-muted-foreground">bin</div>
                  <div className="text-lg font-bold leading-none">{item.binNumber}</div>
                </div>
                <div className="min-w-0 flex-1">
                  <Link href={`/stock/${item.id}`} className="font-medium hover:underline">{item.name}</Link>
                  <div className="text-sm text-muted-foreground truncate">
                    {[item.supplierName, item.locationName, item.sku].filter(Boolean).join(" · ") || "No supplier"}
                  </div>
                </div>
                {item.needsReorder && (
                  <Badge variant="secondary" className="bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 shrink-0">
                    on order
                  </Badge>
                )}
                <div className="text-right w-28 shrink-0">
                  <div className="text-lg font-semibold leading-none">{item.quantityOnHand}</div>
                  <div className="text-xs text-muted-foreground whitespace-nowrap">
                    {item.unit} · min {item.minQuantity}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    size="icon" variant="outline" aria-label={`Take one ${item.name}`}
                    disabled={move.isPending || item.quantityOnHand === 0}
                    onClick={() => take(item.id, item.name, "use")}
                  >
                    <Minus className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon" variant="outline" aria-label={`Add one ${item.name}`}
                    disabled={move.isPending}
                    onClick={() => take(item.id, item.name, "receive")}
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </AppLayout>
  );
}
