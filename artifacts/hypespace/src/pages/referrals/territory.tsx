import { useState } from "react";
import { Link } from "wouter";
import { TrendingUp, AlertTriangle } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useTerritory } from "@/hooks/use-referrals";

const money = (n: number) =>
  n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/**
 * Did calling on practices change what they send back? The calls and the
 * production, on the same months, with nothing between them inferred.
 */
export default function Territory() {
  const [months, setMonths] = useState(6);
  const { data, isLoading, isError } = useTerritory(months);

  const peak = data ? Math.max(1, ...data.months.map((m) => m.revenue)) : 1;
  const peakVisits = data ? Math.max(1, ...data.months.map((m) => m.visits)) : 1;

  return (
    <AppLayout>
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <TrendingUp className="h-6 w-6 text-primary" /> Attribution
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            What the team did, and what came back, month by month.
          </p>
        </div>
        <div className="flex gap-1">
          {[3, 6, 12].map((m) => (
            <Button key={m} size="sm" variant={months === m ? "default" : "outline"} onClick={() => setMonths(m)}>
              {m}m
            </Button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-4">{[0, 1].map((i) => <Skeleton key={i} className="h-48 w-full" />)}</div>
      ) : isError || !data ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load the attribution view.</CardContent></Card>
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Visits and production</CardTitle></CardHeader>
            <CardContent>
              <div className="flex items-stretch gap-3 h-44">
                {data.months.map((m) => (
                  <div key={m.month} className="flex-1 flex flex-col items-center gap-1 min-w-0 h-full">
                    <div className="flex-1 min-h-0 w-full flex items-end gap-1">
                      <div
                        className="flex-1 bg-primary/80 rounded-t min-h-[2px]"
                        style={{ height: `${Math.max(2, Math.round((m.revenue / peak) * 100))}%` }}
                        title={`${money(m.revenue)} production`}
                      />
                      <div
                        className="flex-1 bg-muted-foreground/30 rounded-t min-h-[2px]"
                        style={{ height: `${Math.max(2, Math.round((m.visits / peakVisits) * 100))}%` }}
                        title={`${m.visits} visits`}
                      />
                    </div>
                    <div className="text-[11px] text-muted-foreground truncate w-full text-center">
                      {m.month.slice(5)}
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex gap-4 text-xs text-muted-foreground">
                <span className="flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-primary/80" /> production</span>
                <span className="flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-muted-foreground/30" /> visits</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">By owner</CardTitle></CardHeader>
            <CardContent className="text-sm">
              {data.owners.length === 0 ? (
                <p className="text-muted-foreground">No referral sources yet.</p>
              ) : (
                <table className="w-full">
                  <thead className="text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="text-left py-1">Owner</th>
                      <th className="text-right">Sources</th>
                      <th className="text-right">Active</th>
                      <th className="text-right">Visits</th>
                      <th className="text-right">Patients</th>
                      <th className="text-right">Production</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {data.owners.map((o) => (
                      <tr key={o.userId ?? "none"}>
                        <td className="py-2">{o.name}</td>
                        <td className="py-2 text-right">{o.sources}</td>
                        <td className="py-2 text-right">{o.activeSources}</td>
                        <td className="py-2 text-right">{o.visits}</td>
                        <td className="py-2 text-right">{o.patients}</td>
                        <td className="py-2 text-right">{money(o.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-500" /> Nobody has called on these
              </CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {data.needsAttention.length === 0 ? (
                <p className="text-muted-foreground">
                  Every practice you track has been visited in the last {data.windowMonths} months.
                </p>
              ) : (
                <ul className="divide-y">
                  {data.needsAttention.map((n) => (
                    <li key={n.id} className="py-2 flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <Link href={`/referrals/${n.id}`} className="font-medium hover:underline">
                          {n.companyName}
                        </Link>
                        <span className="ml-2 text-muted-foreground">{n.ownerName ?? "Unassigned"}</span>
                      </div>
                      <Badge variant="secondary" className="capitalize shrink-0">
                        {n.lastVisitAt ? `last seen ${new Date(n.lastVisitAt).toLocaleDateString()}` : "never visited"}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </AppLayout>
  );
}
