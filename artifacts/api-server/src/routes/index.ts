import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import rateLimit from "express-rate-limit";
import { db, teamMembersTable, eventsTable, orgModulesTable } from "@workspace/db";
import { isRole, requiredRole, roleAtLeast, type Role } from "../lib/roles";
import { canRead, canWrite, effectiveStatus, moduleForPath } from "../lib/modules";
import { and, eq } from "drizzle-orm";
import healthRouter from "./health";
import authRouter from "./auth";
import organizationsRouter from "./organizations";
import teamRouter from "./team";
import eventsRouter from "./events";
import guestsRouter from "./guests";
import campaignsRouter from "./campaigns";
import socialRouter from "./social";
import dashboardRouter from "./dashboard";
import remindersRouter from "./reminders";
import integrationsRouter from "./integrations";
import sendingDomainsRouter from "./sending-domains";
import plansRouter from "./plans";
import emailProviderRouter from "./email-provider";
import modulesRouter from "./modules";
import contactsRouter from "./contacts";
import referralsRouter from "./referrals";
import visitsRouter from "./visits";
import inventoryRouter from "./inventory";
import purchaseOrdersRouter from "./purchase-orders";
import billingRouter from "./billing";
import adminRouter from "./admin";
import trackingRouter from "./tracking";

const router: IRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  // Called on every page load; not credential endpoints
  skip: (req) => req.path === "/me" || req.path === "/logout",
  message: { error: "Too many attempts, please try again later." },
});

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Rate limit exceeded for AI generation." },
});

router.use("/auth", authLimiter);
router.use("/admin/login", authLimiter);
router.use("/organizations/:orgId/campaigns/ai-generate", aiLimiter);
router.use("/organizations/:orgId/campaigns/ai-generate-image", aiLimiter);

// Auth guard: blocks all routes except auth, health, and public endpoints
function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.session?.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

// Apply requireAuth to everything EXCEPT open paths
// Open paths: /auth/* (login/register/logout/me), /healthz, /health, /public/*, /track/*
// Tracking endpoints are unauthenticated by design — email clients load them without sessions
// /invite/* is reached from an email link, by someone who has no account yet.
// /billing/webhook is called by Stripe, which signs the request; the
// signature is the only thing trusted there.
const openPaths = ["/auth/", "/healthz", "/health", "/public/", "/track/", "/plans", "/admin/", "/invite/", "/billing/webhook"];
router.use((req: Request, res: Response, next: NextFunction) => {
  if (openPaths.some((p) => req.path.startsWith(p))) return next();
  return requireAuth(req, res, next);
});

// Cross-org IDOR guard plus role check: every /organizations/:orgId/* request
// must come from an active member of that org whose role allows the action.
// requireAuth above guarantees session.userId is set by the time we reach here.
//
// req.path here is relative to the mount point, so it is "/team" or
// "/events/12/guests" — see lib/roles.ts for what each path requires.
async function requireOrgMembership(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgIdRaw = req.params.orgId;
    const orgId = parseInt(Array.isArray(orgIdRaw) ? orgIdRaw[0] : orgIdRaw, 10);
    if (!Number.isFinite(orgId) || orgId <= 0) {
      res.status(400).json({ error: "Invalid organization id" });
      return;
    }
    const userId = req.session?.userId;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const [membership] = await db
      .select({
        memberId: teamMembersTable.id,
        orgId: teamMembersTable.organizationId,
        role: teamMembersTable.role,
        status: teamMembersTable.status,
      })
      .from(teamMembersTable)
      .where(and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.organizationId, orgId)))
      .limit(1);
    if (!membership) {
      res.status(403).json({ error: "FORBIDDEN", message: "You do not have access to this organization" });
      return;
    }
    // Suspended and still-invited members keep their row but lose access.
    if (membership.status !== "active") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: membership.status === "suspended"
          ? "Your access to this organization has been suspended"
          : "Your membership of this organization is not active yet",
      });
      return;
    }

    const role: Role = isRole(membership.role) ? membership.role : "member";
    const needed = requiredRole(req.method, req.path);
    if (!roleAtLeast(role, needed)) {
      res.status(403).json({
        error: "FORBIDDEN",
        message: `This action requires the ${needed} role or higher. Yours is ${role}.`,
        requiredRole: needed,
        yourRole: role,
      });
      return;
    }

    req.orgMembership = { organizationId: orgId, memberId: membership.memberId, role, status: membership.status };

    // Module licence: a module's routes need an active row in org_modules.
    // Platform core (the org record, team, plan, integrations, settings) is
    // not a module and skips this lookup entirely.
    const mod = moduleForPath(req.path);
    if (mod) {
      const [licence] = await db
        .select({ status: orgModulesTable.status, endsAt: orgModulesTable.endsAt, tier: orgModulesTable.tier })
        .from(orgModulesTable)
        .where(and(eq(orgModulesTable.organizationId, orgId), eq(orgModulesTable.module, mod.key)))
        .limit(1);
      const status = effectiveStatus(licence);
      const isRead = req.method === "GET" || req.method === "HEAD";
      if (!(isRead ? canRead(status) : canWrite(status))) {
        res.status(403).json({
          error: "MODULE_UNAVAILABLE",
          message: status === "read_only"
            ? `${mod.name} is read-only for this organization.`
            : `${mod.name} is not enabled for this organization.`,
          module: mod.key,
          moduleName: mod.name,
          status,
        });
        return;
      }
      req.moduleAccess = { module: mod.key, status, tier: licence?.tier ?? null };
    }

    next();
  } catch (err) {
    next(err);
  }
}
router.use("/organizations/:orgId", requireOrgMembership);

// Every /organizations/:orgId/events/:eventId/* handler may assume the event
// belongs to the org. Uses parseInt like the handlers do, so "12abc" can't be
// read as a different id here than there. Non-numeric siblings (ai-describe) pass.
async function requireEventInOrg(req: Request, res: Response, next: NextFunction): Promise<void> {
  const orgId = parseInt(String(req.params.orgId), 10);
  const eventId = parseInt(String(req.params.eventId), 10);
  if (Number.isNaN(eventId)) return next();
  const [event] = await db
    .select({ id: eventsTable.id })
    .from(eventsTable)
    .where(and(eq(eventsTable.id, eventId), eq(eventsTable.organizationId, orgId)));
  if (!event) {
    res.status(404).json({ error: "Event not found" });
    return;
  }
  next();
}
router.use("/organizations/:orgId/events/:eventId", requireEventInOrg);

router.use(healthRouter);
router.use(authRouter);
router.use(organizationsRouter);
router.use(teamRouter);
router.use(eventsRouter);
router.use(guestsRouter);
router.use(campaignsRouter);
router.use(socialRouter);
router.use(dashboardRouter);
router.use(remindersRouter);
router.use(integrationsRouter);
router.use(sendingDomainsRouter);
router.use(plansRouter);
router.use(emailProviderRouter);
router.use(modulesRouter);
router.use(contactsRouter);
router.use(referralsRouter);
router.use(visitsRouter);
router.use(inventoryRouter);
router.use(purchaseOrdersRouter);
router.use(billingRouter);
router.use("/track", trackingRouter);
router.use(adminRouter);

export default router;
