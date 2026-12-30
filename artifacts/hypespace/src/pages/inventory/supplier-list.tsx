import { useState } from "react";
import { Link } from "wouter";
import { Truck, Plus, ExternalLink } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useAddSupplier, useSuppliers } from "@/hooks/use-inventory";

/** Who you buy from. Each one is a company the whole platform shares. */
export default function SupplierList() {
  const { data, isLoading, isError } = useSuppliers();
  const add = useAddSupplier();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", accountNumber: "", orderUrl: "", phone: "" });

  const submit = async () => {
    try {
      await add.mutateAsync({
        name: form.name.trim(),
        accountNumber: form.accountNumber.trim() || undefined,
        orderUrl: form.orderUrl.trim() || undefined,
        phone: form.phone.trim() || undefined,
      });
      toast({ title: "Supplier added" });
      setForm({ name: "", accountNumber: "", orderUrl: "", phone: "" });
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
            <Truck className="h-6 w-6 text-primary" /> Suppliers
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Who you buy from. Each is a company shared with the rest of the platform.
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-1" /> Add supplier</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add a supplier</DialogTitle>
              <DialogDescription>
                If this company is already in your contacts, it will be matched rather than duplicated.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <Label htmlFor="name">Company</Label>
                <Input id="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Darby Dental" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="acct">Account number</Label>
                  <Input id="acct" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} />
                </div>
                <div>
                  <Label htmlFor="phone">Phone</Label>
                  <Input id="phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                </div>
              </div>
              <div>
                <Label htmlFor="url">Ordering page</Label>
                <Input id="url" value={form.orderUrl} onChange={(e) => setForm({ ...form, orderUrl: e.target.value })} placeholder="https://" />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={submit} disabled={add.isPending || !form.name.trim()}>
                {add.isPending ? "Adding…" : "Add supplier"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : isError ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load suppliers.</CardContent></Card>
      ) : data!.suppliers.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            No suppliers yet. Add one, then the items you buy from them.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {data!.suppliers.map((s) => (
            <Card key={s.id}>
              <CardContent className="p-4 flex items-center justify-between gap-4 flex-wrap">
                <div className="min-w-0">
                  <div className="font-medium truncate">{s.name}</div>
                  <div className="text-sm text-muted-foreground truncate">
                    {s.repContactId && s.repName ? (
                      <>
                        Rep: <Link href={`/contacts/${s.repContactId}`} className="hover:underline">{s.repName}</Link>
                        {s.phone ? ` · ${s.phone}` : ""}
                      </>
                    ) : (
                      [s.accountNumber ? `acct ${s.accountNumber}` : null, s.phone].filter(Boolean).join(" · ") || "No contact details"
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  {s.orderUrl && (
                    <a href={s.orderUrl} target="_blank" rel="noreferrer noopener">
                      <Button variant="outline" size="sm"><ExternalLink className="h-4 w-4 mr-1" /> Order</Button>
                    </a>
                  )}
                  <div className="text-right w-20">
                    <div className="font-medium">{s.itemCount}</div>
                    <div className="text-xs text-muted-foreground">items</div>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </AppLayout>
  );
}
