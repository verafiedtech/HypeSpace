import { useState } from "react";
import { Link, useRoute } from "wouter";
import { ArrowLeft, Building2, MapPin, Users, CalendarCheck, Plus } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  useLogVisit, useRecordReferral, useReferralSource, useUpdateReferralSource,
} from "@/hooks/use-referrals";

const money = (n: number) =>
  n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });

const thisMonth = () => {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

const STATUSES = ["prospect", "active", "dormant", "lost"];

/** One referring practice: who works there, what you did, what came back. */
export default function ReferralDetail() {
  const [, params] = useRoute("/referrals/:id");
  const id = Number(params?.id ?? 0);
  const { data, isLoading, isError } = useReferralSource(id);
  const update = useUpdateReferralSource(id);
  const logVisit = useLogVisit();
  const record = useRecordReferral();
  const { toast } = useToast();

  const [visitOpen, setVisitOpen] = useState(false);
  const [visit, setVisit] = useState({ contactId: "", kind: "drop_in", outcome: "met", notes: "" });
  const [figureOpen, setFigureOpen] = useState(false);
  const [figure, setFigure] = useState({ month: thisMonth(), patients: "", revenue: "" });

  if (isLoading) {
    return <AppLayout><Skeleton className="h-64 w-full" /></AppLayout>;
  }
  if (isError || !data) {
    return (
      <AppLayout>
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load this referral source.</CardContent></Card>
      </AppLayout>
    );
  }

  const saveVisit = async () => {
    try {
      await logVisit.mutateAsync({
        companyId: data.companyId,
        contactId: visit.contactId ? Number(visit.contactId) : null,
        kind: visit.kind,
        outcome: visit.outcome,
        notes: visit.notes.trim() || undefined,
      });
      toast({ title: "Visit logged" });
      setVisit({ contactId: "", kind: "drop_in", outcome: "met", notes: "" });
      setVisitOpen(false);
    } catch (err) {
      toast({
        title: "Could not log the visit",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const saveFigure = async () => {
    try {
      await record.mutateAsync({
        companyId: data.companyId,
        month: figure.month,
        patients: Number(figure.patients || 0),
        revenue: figure.revenue ? Number(figure.revenue) : undefined,
      });
      toast({ title: `${figure.month} recorded` });
      setFigureOpen(false);
    } catch (err) {
      toast({
        title: "Could not record the figure",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  return (
    <AppLayout>
      <Link href="/referrals">
        <Button variant="ghost" size="sm" className="mb-4"><ArrowLeft className="h-4 w-4 mr-1" /> All sources</Button>
      </Link>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-xl">
                <Building2 className="h-5 w-5 text-primary" /> {data.companyName}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="text-muted-foreground space-y-1">
                {data.company.category && <div>{data.company.category}</div>}
                {data.company.address && <div>{data.company.address}</div>}
                {(data.company.city || data.company.postalCode) && (
                  <div className="flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" /> {[data.company.city, data.company.postalCode].filter(Boolean).join(" ")}
                  </div>
                )}
                {data.company.phone && <div>{data.company.phone}</div>}
              </div>

              <div className="pt-3 border-t">
                <Label className="text-xs uppercase text-muted-foreground">Status</Label>
                <div className="mt-1 flex gap-1 flex-wrap">
                  {STATUSES.map((s) => (
                    <Button
                      key={s}
                      size="sm"
                      variant={data.status === s ? "default" : "outline"}
                      className="capitalize"
                      onClick={() => update.mutate({ status: s })}
                      disabled={update.isPending}
                    >
                      {s}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t grid grid-cols-2 gap-3">
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Owner</div>
                  <div className="mt-0.5">{data.ownerName ?? "Unassigned"}</div>
                </div>
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Territory</div>
                  <div className="mt-0.5">{data.territory ?? "—"}</div>
                </div>
              </div>

              <div className="pt-3 border-t grid grid-cols-2 gap-3">
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Patients</div>
                  <div className="mt-0.5 text-lg font-semibold">{data.patients}</div>
                </div>
                <div>
                  <div className="text-xs uppercase text-muted-foreground">Production</div>
                  <div className="mt-0.5 text-lg font-semibold">{money(data.revenue)}</div>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Users className="h-4 w-4 text-primary" /> People here
              </CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {data.people.length === 0 ? (
                <p className="text-muted-foreground">
                  Nobody from this practice is in your contacts yet. Anyone invited to an event
                  appears here automatically.
                </p>
              ) : (
                <ul className="space-y-2">
                  {data.people.map((p) => (
                    <li key={p.id}>
                      <Link href={`/contacts/${p.id}`} className="hover:underline font-medium">{p.name}</Link>
                      <div className="text-xs text-muted-foreground">
                        {[p.specialty, p.title, p.email].filter(Boolean).join(" · ")}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="lg:col-span-2 space-y-6">
          <Card>
            <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <CalendarCheck className="h-4 w-4 text-primary" /> Visits
              </CardTitle>
              <Dialog open={visitOpen} onOpenChange={setVisitOpen}>
                <DialogTrigger asChild>
                  <Button size="sm"><Plus className="h-4 w-4 mr-1" /> Log visit</Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Log a visit to {data.companyName}</DialogTitle>
                    <DialogDescription>Recorded against you, with today's date.</DialogDescription>
                  </DialogHeader>
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="kind">Kind</Label>
                        <select
                          id="kind"
                          className="w-full h-9 rounded-md border bg-background px-3 text-sm"
                          value={visit.kind}
                          onChange={(e) => setVisit({ ...visit, kind: e.target.value })}
                        >
                          {["drop_in", "scheduled", "call", "email", "lunch", "event"].map((k) => (
                            <option key={k} value={k}>{k.replace("_", " ")}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <Label htmlFor="outcome">Outcome</Label>
                        <select
                          id="outcome"
                          className="w-full h-9 rounded-md border bg-background px-3 text-sm"
                          value={visit.outcome}
                          onChange={(e) => setVisit({ ...visit, outcome: e.target.value })}
                        >
                          {["met", "left_materials", "not_available", "declined"].map((o) => (
                            <option key={o} value={o}>{o.replace("_", " ")}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {data.people.length > 0 && (
                      <div>
                        <Label htmlFor="who">Who did you see?</Label>
                        <select
                          id="who"
                          className="w-full h-9 rounded-md border bg-background px-3 text-sm"
                          value={visit.contactId}
                          onChange={(e) => setVisit({ ...visit, contactId: e.target.value })}
                        >
                          <option value="">Not recorded</option>
                          {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                      </div>
                    )}
                    <div>
                      <Label htmlFor="notes">Notes</Label>
                      <Textarea
                        id="notes"
                        value={visit.notes}
                        onChange={(e) => setVisit({ ...visit, notes: e.target.value })}
                        placeholder="What was said, what to follow up on"
                      />
                    </div>
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setVisitOpen(false)}>Cancel</Button>
                    <Button onClick={saveVisit} disabled={logVisit.isPending}>
                      {logVisit.isPending ? "Saving…" : "Log visit"}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </CardHeader>
            <CardContent className="text-sm">
              {data.visits.length === 0 ? (
                <p className="text-muted-foreground">No visits logged yet.</p>
              ) : (
                <ul className="divide-y">
                  {data.visits.map((v) => (
                    <li key={v.id} className="py-2.5 flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Badge variant="secondary" className="capitalize">{v.kind.replace("_", " ")}</Badge>
                          <span className="text-muted-foreground capitalize">{v.outcome.replace("_", " ")}</span>
                          {v.contactName && <span className="text-muted-foreground">· {v.contactName}</span>}
                        </div>
                        {v.notes && <p className="mt-1 text-muted-foreground">{v.notes}</p>}
                      </div>
                      <div className="text-right text-xs text-muted-foreground shrink-0">
                        <div>{new Date(v.visitedAt).toLocaleDateString()}</div>
                        <div>{v.userName ?? ""}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base">What came back</CardTitle>
              <Dialog open={figureOpen} onOpenChange={setFigureOpen}>
                <DialogTrigger asChild>
                  <Button size="sm" variant="outline"><Plus className="h-4 w-4 mr-1" /> Record a month</Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Record referrals from {data.companyName}</DialogTitle>
                    <DialogDescription>
                      Entering a month again corrects it rather than adding to it.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <Label htmlFor="month">Month</Label>
                      <Input
                        id="month" type="month" value={figure.month}
                        onChange={(e) => setFigure({ ...figure, month: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="patients">Patients</Label>
                      <Input
                        id="patients" type="number" min="0" value={figure.patients}
                        onChange={(e) => setFigure({ ...figure, patients: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="revenue">Production</Label>
                      <Input
                        id="revenue" type="number" min="0" step="0.01" value={figure.revenue}
                        onChange={(e) => setFigure({ ...figure, revenue: e.target.value })}
                      />
                    </div>
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setFigureOpen(false)}>Cancel</Button>
                    <Button onClick={saveFigure} disabled={record.isPending}>
                      {record.isPending ? "Saving…" : "Record"}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </CardHeader>
            <CardContent className="text-sm">
              {data.months.length === 0 ? (
                <p className="text-muted-foreground">
                  Nothing recorded yet. Once this practice starts referring, record the monthly
                  figure here and it becomes part of the attribution view.
                </p>
              ) : (
                <table className="w-full">
                  <thead className="text-xs uppercase text-muted-foreground">
                    <tr><th className="text-left py-1">Month</th><th className="text-right">Patients</th><th className="text-right">Production</th></tr>
                  </thead>
                  <tbody className="divide-y">
                    {data.months.map((m) => (
                      <tr key={m.month}>
                        <td className="py-2">{m.month}</td>
                        <td className="py-2 text-right">{m.patients}</td>
                        <td className="py-2 text-right">{money(m.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppLayout>
  );
}
