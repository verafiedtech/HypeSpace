import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useModules } from "@/hooks/use-modules";

/**
 * Keeps a module's pages out of reach when the organization has no licence for
 * it. The server refuses those requests either way — this is so the user sees
 * an explanation instead of a page of errors.
 */
export function ModuleGate({ module, children }: { module: string; children: ReactNode }) {
  const { isLoading, canOpen, modules } = useModules();

  // Don't flash the locked card while the licence is still loading.
  if (isLoading) return null;
  if (canOpen(module)) return <>{children}</>;

  const name = modules.find((m) => m.key === module)?.name ?? "This module";

  return (
    <AppLayout>
      <Card className="max-w-xl mx-auto mt-10">
        <CardHeader>
          <div className="mb-2 w-fit rounded-md bg-muted p-2 text-muted-foreground">
            <Lock className="h-5 w-5" />
          </div>
          <CardTitle>{name} is not enabled</CardTitle>
          <CardDescription>
            This organization does not have access to {name}. Your existing data is kept and
            becomes available again as soon as the module is switched back on.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Ask the person who manages your account to add it to your plan.
        </CardContent>
      </Card>
    </AppLayout>
  );
}
