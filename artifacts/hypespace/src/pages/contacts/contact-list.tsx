import { useState } from "react";
import { Link } from "wouter";
import { Users, Search, Building2, Mail, MailX } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useContacts } from "@/hooks/use-contacts";

/**
 * Everyone the organization deals with, once each — the record every module
 * shares, rather than a guest list per event.
 */
export default function ContactList() {
  const [search, setSearch] = useState("");
  const { data, isLoading, isError } = useContacts(search);

  return (
    <AppLayout>
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Users className="h-6 w-6 text-primary" /> Contacts
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            One record per person, shared by every app. {data ? `${data.total} in total.` : ""}
          </p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or email"
            className="pl-9"
          />
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
        </div>
      ) : isError ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Could not load contacts.</CardContent></Card>
      ) : data!.contacts.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            {search
              ? "Nobody matches that search."
              : "No contacts yet. Anyone added as a guest or who RSVPs appears here automatically."}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {data!.contacts.map((c) => (
            <Link key={c.id} href={`/contacts/${c.id}`}>
              <Card className="cursor-pointer hover:border-primary/40 transition-colors">
                <CardContent className="p-4 flex items-center gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium truncate">{c.name}</span>
                      {c.emailConsent === "unsubscribed" && (
                        <Badge variant="outline" className="text-[10px] gap-1">
                          <MailX className="h-3 w-3" /> Unsubscribed
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground flex items-center gap-3 mt-0.5 flex-wrap">
                      <span className="flex items-center gap-1"><Mail className="h-3 w-3" />{c.email}</span>
                      {c.companyName && (
                        <span className="flex items-center gap-1"><Building2 className="h-3 w-3" />{c.companyName}</span>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-sm font-semibold">{c.eventCount}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {c.eventCount === 1 ? "event" : "events"}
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
