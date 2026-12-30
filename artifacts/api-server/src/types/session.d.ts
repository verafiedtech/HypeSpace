import "express-session";
import type { Role } from "../lib/roles";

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
    }
  }
}
