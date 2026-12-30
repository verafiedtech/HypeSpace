import { useState } from "react";
import { Link } from "wouter";
import { Building2, Search, Plus, MapPin, TrendingUp } from "lucide-react";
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
import { useAddReferralSource, useReferralSources } from "@/hooks/use-referrals";

const STATUS_STYLE: Record<string, string> = {
  prospect: "bg-muted text-muted-foreground",
  active: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
  dormant: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  lost: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
};

const FILTERS = ["all", "prospect", "active", "dormant", "lost"];

const money = (n: number) =>
  n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });

const sinceDays = (iso: string | null) =>
  iso === null ? null : Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);

/** The practices this organization is trying to earn work from. */
export default function ReferralList() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ companyName: "", category: "", city: "", phone: "", territory: "" });
  const { data, isLoading, isError } = useReferralSources({ search, status });
  const add = useAddReferralSource();
  const { toast } = useToast();

  const submit = async () => {
    if (!form.companyName.trim()) return;
    try {
      await add.mutateAsync({
        companyName: form.companyName.trim(),
        category: form.category.trim() || undefined,
        city: form.city.trim() || undefined,
        phone: form.phone.trim() || undefined,
        territory: form.territory.trim() || undefined,
      });
      toast({ title: "Referral source added" });
      setForm({ companyName: "", category: "", city: "", phone: "", territory: "" });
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
            <Building2 className="h-6 w-6 text-primary" /> Referral Sources
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            The practices that send you work. {data ? `${data.total} tracked.` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by practice or city"
              className="pl-9"
            />
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button><Plus className="h-4 w-4 mr-1" /> Add source</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add a referral source</DialogTitle>
                <DialogDescription>
                  If this practice is already in your contacts from an event, it will be matched
                  rather than duplicated.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div>
                  <Label htmlFor="companyName">Practice name</Label>
                  <Input
                    id="companyName"
                    value={form.companyName}
                    onChange={(e) => setForm({ ...form, companyName: e.target.value })}
                    placeholder="Brightsmile Dental"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="category">Type</Label>
                    <Input
                      id="category"
                      value={form.category}
                      onChange={(e) => setForm({ ...form, category: e.target.value })}
                      placeholder="General dentist"
                    />
                  </div>
                  <div>
                    <Label htmlFor="city">City</Label>
                    <Input id="city" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="phone">Phone</Label>
                    <Input id="phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                  </div>
                  <div>
                    <Label htmlFor="territory">Territory</Label>
                    <Input
                      id="territory"
                      value={form.territory}
                      onChange={(e) => setForm({ ...form, territory: e.target.value })}
                      placeholder="North"
                    />
                  </div>
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
                <Button onClick={submit} disabled={add.isPending || !form.companyName.trim()}>
                  {add.isPending ? "Adding…" : "Add source"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="mb-4 flex gap-1 flex-wrap">
        {FILTERS.map((f) => (
          <Button
            key={f}
            size="sm"
            variant={status === f ? "default" : "outline"}
            onClick={() => setStatus(f)}
            className="capitalize"
          >
            {f}
          </Button>
        ))}
      </div>

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
      ) : isError ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load referral sources.</CardContent></Card>
      ) : data!.sources.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            {search || status !== "all"
              ? "No practices match that."
              : "No referral sources yet. Add the practices you want work from, then log the calls you make on them."}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {data!.sources.map((s) => {
            const days = sinceDays(s.lastVisitAt);
            return (
              <Link key={s.id} href={`/referrals/${s.id}`}>
                <Card className="hover:border-primary/50 transition-colors cursor-pointer">
                  <CardContent className="p-4 flex items-center justify-between gap-4 flex-wrap">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium truncate">{s.companyName}</span>
                        <Badge className={STATUS_STYLE[s.status] ?? STATUS_STYLE.prospect} variant="secondary">
                          {s.status}
                        </Badge>
                        {s.territory && (
                          <span className="text-xs text-muted-foreground flex items-center gap-1">
                            <MapPin className="h-3 w-3" /> {s.territory}
                          </span>
                        )}
                      </div>
                      <div className="text-sm text-muted-foreground mt-0.5 truncate">
                        {[s.category, s.city, s.ownerName ? `Owner: ${s.ownerName}` : "Unassigned"]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    <div className="flex items-center gap-6 text-sm shrink-0">
                      <div className="text-right">
                        <div className="font-medium">{s.visitCount}</div>
                        <div className="text-xs text-muted-foreground">
                          {days === null ? "no visits" : days === 0 ? "seen today" : `${days}d ago`}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-medium flex items-center gap-1 justify-end">
                          <TrendingUp className="h-3.5 w-3.5 text-muted-foreground" /> {s.patients}
                        </div>
                        <div className="text-xs text-muted-foreground">patients</div>
                      </div>
                      <div className="text-right w-24">
                        <div className="font-medium">{money(s.revenue)}</div>
                        <div className="text-xs text-muted-foreground">production</div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}
    </AppLayout>
  );
}
