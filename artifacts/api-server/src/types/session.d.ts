import "express-session";
import type { Role } from "../lib/roles";
import type { ModuleStatus } from "../lib/modules";

declare module "express-session" {
  interface SessionData {
    userId: number;
    isAdmin?: boolean;
    impersonating?: boolean;
  }
}

declare global {
  namespace Express {
    interface Request {
      /** Set by requireOrgMembership for every /organizations/:orgId route. */
      orgMembership?: { organizationId: number; memberId: number; role: Role; status: string };
      /** Set when the route belongs to a module; absent for platform core. */
      moduleAccess?: { module: string; status: ModuleStatus; tier: string | null };
    }
  }
}
