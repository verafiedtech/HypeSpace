import { Link } from "wouter";
import { MapPin, Building2 } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useVisits } from "@/hooks/use-referrals";

/** Every call the team has logged, newest first. */
export default function VisitLog() {
  const { data, isLoading, isError } = useVisits();

  return (
    <AppLayout>
      <div className="mb-6">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <MapPin className="h-6 w-6 text-primary" /> Visits
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Every call the team has logged. {data ? `${data.total} in total.` : ""}
        </p>
      </div>

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : isError ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load visits.</CardContent></Card>
      ) : data!.visits.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            No visits logged yet. Open a referral source and log the first one.
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0 divide-y">
            {data!.visits.map((v) => (
              <div key={v.id} className="p-4 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Building2 className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="font-medium truncate">{v.companyName}</span>
                    <Badge variant="secondary" className="capitalize">{v.kind.replace("_", " ")}</Badge>
                    <span className="text-sm text-muted-foreground capitalize">{v.outcome.replace("_", " ")}</span>
                  </div>
                  <div className="text-sm text-muted-foreground mt-1">
                    {v.contactName ? (
                      <Link href={`/contacts/${v.contactId}`} className="hover:underline">{v.contactName}</Link>
                    ) : null}
                    {v.contactName && v.notes ? " — " : null}
                    {v.notes}
                  </div>
                </div>
                <div className="text-right text-xs text-muted-foreground shrink-0">
                  <div>{new Date(v.visitedAt).toLocaleDateString()}</div>
                  <div>{v.userName ?? ""}</div>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </AppLayout>
  );
}
