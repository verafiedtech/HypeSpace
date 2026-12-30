import { Link, useParams } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { ArrowLeft, Building2, Mail, Phone, Stethoscope, CalendarDays } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/components/auth-provider";
import { useContact, setContactConsent } from "@/hooks/use-contacts";

const RSVP_LABEL: Record<string, string> = {
  confirmed: "Attending",
  declined: "Declined",
  maybe: "Maybe",
  invited: "Invited",
  added: "Added",
};

/** One person: their details, their consent, and every event they appear in. */
export default function ContactDetail() {
  const { id } = useParams<{ id: string }>();
  const contactId = parseInt(id, 10);
  const { data, isLoading, isError } = useContact(contactId);
  const { activeOrgId } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const changeConsent = async (status: string) => {
    try {
      await setContactConsent(activeOrgId, contactId, status);
      queryClient.invalidateQueries({ queryKey: ["contact", activeOrgId, contactId] });
      queryClient.invalidateQueries({ queryKey: ["contacts", activeOrgId] });
      toast({ title: status === "unsubscribed" ? "Marked as unsubscribed" : "Marked as subscribed" });
    } catch {
      toast({ title: "Could not update consent", variant: "destructive" });
    }
  };

  if (isLoading) {
    return <AppLayout><Skeleton className="h-40 w-full" /></AppLayout>;
  }
  if (isError || !data) {
    return (
      <AppLayout>
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Contact not found.</CardContent></Card>
      </AppLayout>
    );
  }

  const unsubscribed = data.emailConsent === "unsubscribed";

  return (
    <AppLayout>
      <Link href="/contacts">
        <Button variant="ghost" size="sm" className="mb-4 gap-2 -ml-2">
          <ArrowLeft className="h-4 w-4" /> All contacts
        </Button>
      </Link>

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="md:col-span-1">
          <CardHeader>
            <CardTitle className="text-lg">{data.name}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Mail className="h-4 w-4 shrink-0" /><span className="truncate">{data.email}</span>
            </div>
            {data.phone && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Phone className="h-4 w-4 shrink-0" />{data.phone}
              </div>
            )}
            {data.companyName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Building2 className="h-4 w-4 shrink-0" />{data.companyName}
              </div>
            )}
            {data.specialty && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Stethoscope className="h-4 w-4 shrink-0" />{data.specialty}
              </div>
            )}

            <div className="pt-3 border-t">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Email</span>
                <Badge variant={unsubscribed ? "outline" : "secondary"}>
                  {unsubscribed ? "Unsubscribed" : data.emailConsent === "subscribed" ? "Subscribed" : "No record"}
                </Badge>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="w-full"
                onClick={() => changeConsent(unsubscribed ? "subscribed" : "unsubscribed")}
              >
                {unsubscribed ? "Mark as subscribed" : "Mark as unsubscribed"}
              </Button>
              <p className="text-[11px] text-muted-foreground mt-2">
                Unsubscribing stops every email from this organisation, across all apps.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <CalendarDays className="h-5 w-5 text-primary" /> History
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {data.stats.events} {data.stats.events === 1 ? "event" : "events"} · {data.stats.confirmed} attended
              {data.stats.declined > 0 && ` · ${data.stats.declined} declined`}
            </p>
          </CardHeader>
          <CardContent>
            {data.history.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing recorded for this person yet.</p>
            ) : (
              <div className="space-y-2">
                {data.history.map((h) => (
                  <Link key={h.guestId} href={`/events/${h.eventId}`}>
                    <div className="flex items-center justify-between gap-3 rounded-lg border p-3 cursor-pointer hover:border-primary/40 transition-colors">
                      <div className="min-w-0">
                        <div className="font-medium text-sm truncate">{h.eventTitle}</div>
                        <div className="text-xs text-muted-foreground">
                          {format(parseISO(h.startDate), "d MMM yyyy")}
                        </div>
                      </div>
                      <Badge variant="secondary" className="shrink-0">{RSVP_LABEL[h.rsvp] ?? h.rsvp}</Badge>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
