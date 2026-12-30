import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth-provider";

export type ModuleStatus = "active" | "read_only" | "disabled" | "not_licensed";

export interface AppModule {
  key: string;
  name: string;
  description: string;
  /** Lucide icon name; see ICONS in module-launcher.tsx. */
  icon: string;
  path: string;
  nav: { path: string; label: string; icon: string }[];
  status: ModuleStatus;
  enabled: boolean;
  tier: string | null;
  endsAt: string | null;
}

/**
 * The modules this organization has, as the server reports them. The server
 * enforces access on every request — this only decides what the app shows.
 */
export function useModules() {
  const { activeOrgId } = useAuth();
  const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

  const query = useQuery({
    queryKey: ["org_modules", activeOrgId],
    enabled: activeOrgId > 0,
    queryFn: async (): Promise<AppModule[]> => {
      const res = await fetch(`${BASE}/api/organizations/${activeOrgId}/modules`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load modules");
      const data = await res.json();
      return data.modules as AppModule[];
    },
    retry: false,
  });

  const modules = query.data ?? [];
  const statusOf = (key: string): ModuleStatus =>
    modules.find((m) => m.key === key)?.status ?? "not_licensed";

  return {
    modules,
    isLoading: query.isLoading,
    statusOf,
    isActive: (key: string) => statusOf(key) === "active",
    canOpen: (key: string) => ["active", "read_only"].includes(statusOf(key)),
  };
}
