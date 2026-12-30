import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { CreditCard, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface BillingModule {
  key: string;
  name: string;
  licenceStatus: "active" | "read_only" | "disabled" | "not_licensed";
  purchasable: boolean;
  subscription: { status: string; tier: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null } | null;
}

const LICENCE_LABEL: Record<string, string> = {
  active: "Active",
  read_only: "Read-only",
  disabled: "Switched off",
  not_licensed: "Not included",
};

/**
 * What the organization pays for, module by module. Paying switches a module
 * on and cancelling makes it read-only — the server does that from the payment
 * provider's webhook, so this page only starts the journey and reports state.
 */
export function ModuleSubscriptions({ orgId }: { orgId: number }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["billing", orgId],
    enabled: orgId > 0,
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/organizations/${orgId}/billing`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load billing");
      return res.json() as Promise<{ configured: boolean; modules: BillingModule[] }>;
    },
    retry: false,
  });

  const post = async (path: string, body?: unknown) => {
    const res = await fetch(`${BASE}/api/organizations/${orgId}/billing/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.message ?? "Something went wrong");
    return json as { checkoutUrl?: string; portalUrl?: string };
  };

  const subscribe = async (module: string) => {
    setBusy(module);
    try {
      const { checkoutUrl } = await post("checkout", { module });
      if (checkoutUrl) window.location.href = checkoutUrl;
    } catch (err) {
      toast({ title: "Could not start checkout", description: (err as Error).message, variant: "destructive" });
    } finally {
      setBusy(null);
      queryClient.invalidateQueries({ queryKey: ["billing", orgId] });
    }
  };

  const manage = async () => {
    setBusy("portal");
    try {
      const { portalUrl } = await post("portal");
      if (portalUrl) window.location.href = portalUrl;
    } catch (err) {
      toast({ title: "Could not open billing", description: (err as Error).message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  if (isLoading) return <Skeleton className="h-40 w-full" />;
  if (!data) return null;

  const hasSubscription = data.modules.some((m) => m.subscription);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CreditCard className="h-5 w-5" /> Apps
        </CardTitle>
        <CardDescription>
          {data.configured
            ? "Each app is billed on its own. Cancelling leaves your data in place, read-only."
            : "Online payment is not set up for this installation — apps are switched on by your platform administrator."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {data.modules.map((mod) => (
          <div key={mod.key} className="flex items-center justify-between gap-4 rounded-lg border p-3 flex-wrap">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium text-sm">{mod.name}</span>
                <Badge variant={mod.licenceStatus === "active" ? "secondary" : "outline"} className="text-[10px]">
                  {LICENCE_LABEL[mod.licenceStatus] ?? mod.licenceStatus}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {mod.subscription
                  ? `${mod.subscription.status}${mod.subscription.cancelAtPeriodEnd ? " — ends at the period end" : ""}`
                  : "No subscription"}
              </p>
            </div>
            {data.configured && mod.purchasable && mod.licenceStatus !== "active" && (
              <Button size="sm" onClick={() => subscribe(mod.key)} disabled={busy === mod.key}>
                {busy === mod.key ? "Opening…" : "Subscribe"}
              </Button>
            )}
          </div>
        ))}

        {data.configured && hasSubscription && (
          <Button variant="outline" size="sm" className="gap-2" onClick={manage} disabled={busy === "portal"}>
            <ExternalLink className="h-4 w-4" />
            {busy === "portal" ? "Opening…" : "Manage payment and invoices"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
