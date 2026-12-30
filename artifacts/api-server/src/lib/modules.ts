/**
 * The platform's module catalogue.
 *
 * One login, several modules: an organization sees only the modules it has a
 * licence for (the org_modules table). HypeSpace itself is the "events"
 * module; the platform core — the organization record, team, plan, billing,
 * integrations and account settings — is not a module and is always reachable.
 *
 * Adding a module means adding an entry here and granting it to an org. Moving
 * a feature between modules means moving one path prefix.
 */
export interface ModuleDefinition {
  key: string;
  name: string;
  description: string;
  /** Lucide icon name, so the client does not keep its own copy of this list. */
  icon: string;
  /** Where the module opens in the web app. */
  path: string;
  /**
   * Route prefixes the module owns, relative to /organizations/:orgId.
   * Anything not matched here is platform core and needs no licence.
   */
  apiPrefixes: string[];
  /** Nav entries the web app shows for this module. */
  nav: { path: string; label: string; icon: string }[];
}

export const MODULES: ModuleDefinition[] = [
  {
    key: "events",
    name: "Events & Study Clubs",
    description: "Run events end to end: guests and RSVPs, email campaigns, reminders and social posts.",
    icon: "Calendar",
    path: "/dashboard",
    apiPrefixes: ["/events", "/campaigns", "/social-posts", "/calendar", "/dashboard"],
    nav: [
      { path: "/dashboard", label: "Dashboard", icon: "LayoutDashboard" },
      { path: "/events", label: "Events", icon: "Calendar" },
      { path: "/calendar", label: "Calendar", icon: "CalendarDays" },
      { path: "/campaigns", label: "Campaigns", icon: "Mail" },
      { path: "/social", label: "Social Posts", icon: "Share2" },
    ],
  },
  {
    key: "referrals",
    name: "Referrals & Territory",
    description: "Track referring practices, rep visits and the production each source sends back.",
    icon: "Share2",
    path: "/referrals",
    apiPrefixes: ["/referral-sources", "/visits", "/referrals", "/territory"],
    nav: [
      { path: "/referrals", label: "Referral Sources", icon: "Building2" },
      { path: "/visits", label: "Visits", icon: "MapPin" },
      { path: "/territory", label: "Attribution", icon: "TrendingUp" },
    ],
  },
  {
    key: "inventory",
    name: "Inventory & Ordering",
    description: "Bin-level stock counts, who took what, and draft orders that build themselves as stock runs low.",
    icon: "Boxes",
    path: "/stock",
    apiPrefixes: ["/stock-items", "/stock-movements", "/purchase-orders", "/suppliers", "/stock-locations"],
    nav: [
      { path: "/stock", label: "Stock", icon: "Boxes" },
      { path: "/orders", label: "Orders", icon: "ClipboardList" },
      { path: "/suppliers", label: "Suppliers", icon: "Truck" },
    ],
  },
];

export const MODULE_KEYS = MODULES.map((m) => m.key);

export function isModuleKey(value: string): boolean {
  return MODULE_KEYS.includes(value);
}

export function moduleByKey(key: string): ModuleDefinition | undefined {
  return MODULES.find((m) => m.key === key);
}

/**
 * The module that owns a path, or null for platform core. `path` is relative
 * to /organizations/:orgId, as req.path is inside that mount point.
 */
export function moduleForPath(path: string): ModuleDefinition | null {
  for (const mod of MODULES) {
    if (mod.apiPrefixes.some((p) => path === p || path.startsWith(`${p}/`))) return mod;
  }
  return null;
}

export type ModuleStatus = "active" | "read_only" | "disabled" | "not_licensed";

/**
 * What a licence row actually grants right now. A row that has passed its end
 * date lapses to read_only on its own, so an expiry needs no nightly job.
 */
export function effectiveStatus(
  row: { status: string; endsAt: Date | null } | undefined | null,
  now: Date = new Date(),
): ModuleStatus {
  if (!row) return "not_licensed";
  if (row.status === "disabled") return "disabled";
  if (row.endsAt && row.endsAt.getTime() <= now.getTime()) return "read_only";
  if (row.status === "read_only") return "read_only";
  if (row.status === "active") return "active";
  // An unknown status grants nothing, rather than everything.
  return "disabled";
}

export function canRead(status: ModuleStatus): boolean {
  return status === "active" || status === "read_only";
}

export function canWrite(status: ModuleStatus): boolean {
  return status === "active";
}
