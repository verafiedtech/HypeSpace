import { useState } from "react";
import { useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle, MailX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/**
 * The page an unsubscribe link in an email opens. Public: the token is the
 * only identifier, so nobody has to sign in to stop receiving mail.
 */
export default function Unsubscribe() {
  const { token } = useParams<{ token: string }>();
  const [status, setStatus] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["unsubscribe", token],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/public/unsubscribe/${token}`);
      if (!res.ok) throw new Error("invalid");
      return res.json() as Promise<{ email: string; name: string; organization: string; status: string }>;
    },
    retry: false,
  });

  const set = async (resubscribe: boolean) => {
    setWorking(true);
    try {
      const res = await fetch(`${BASE}/api/public/unsubscribe/${token}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ resubscribe }),
      });
      if (res.ok) setStatus((await res.json()).status);
    } finally {
      setWorking(false);
    }
  };

  const current = status ?? data?.status;

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        {isLoading ? (
          <CardHeader><CardDescription>Loading…</CardDescription></CardHeader>
        ) : isError || !data ? (
          <CardHeader>
            <CardTitle>This link is not valid</CardTitle>
            <CardDescription>
              It may have already been used or replaced. Reply to any email you received and ask to be removed.
            </CardDescription>
          </CardHeader>
        ) : (
          <>
            <CardHeader>
              <div className="mb-2 w-fit rounded-md bg-muted p-2 text-muted-foreground">
                {current === "unsubscribed" ? <CheckCircle className="h-5 w-5" /> : <MailX className="h-5 w-5" />}
              </div>
              <CardTitle>
                {current === "unsubscribed" ? "You have been unsubscribed" : "Unsubscribe from these emails"}
              </CardTitle>
              <CardDescription>
                {current === "unsubscribed"
                  ? `${data.organization} will no longer email ${data.email}.`
                  : `${data.organization} sends email to ${data.email}.`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {current === "unsubscribed" ? (
                <Button variant="outline" onClick={() => set(true)} disabled={working}>
                  {working ? "Working…" : "Resubscribe"}
                </Button>
              ) : (
                <Button onClick={() => set(false)} disabled={working}>
                  {working ? "Working…" : "Unsubscribe"}
                </Button>
              )}
            </CardContent>
          </>
        )}
      </Card>
    </div>
  );
}
