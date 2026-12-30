import { Router, type IRouter } from "express";
import { db, orgModulesTable, organizationsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { MODULES, effectiveStatus, isModuleKey, moduleByKey } from "../lib/modules";

const router: IRouter = Router();

/**
 * The app launcher's data: every module in the catalogue with this
 * organization's licence status, so the client can show what it has and what
 * it does not. The server decides access regardless of what the client draws.
 */
router.get("/organizations/:orgId/modules", async (req, res): Promise<void> => {
  const orgId = parseInt(Array.isArray(req.params.orgId) ? req.params.orgId[0] : req.params.orgId, 10);
  const licences = await db.select().from(orgModulesTable).where(eq(orgModulesTable.organizationId, orgId));

  res.json({
    modules: MODULES.map((mod) => {
      const licence = licences.find((l) => l.module === mod.key);
      const status = effectiveStatus(licence);
      return {
        key: mod.key,
        name: mod.name,
        description: mod.description,
        icon: mod.icon,
        path: mod.path,
        nav: mod.nav,
        status,
        enabled: status === "active",
        tier: licence?.tier ?? null,
        endsAt: licence?.endsAt?.toISOString() ?? null,
      };
    }),
  });
});

// --- Licensing (platform admin only) -------------------------------------
// A customer cannot grant themselves a module: that is a billing decision, so
// it lives behind the admin session until Stripe drives it.

const setModuleBody = z.object({
  status: z.enum(["active", "read_only", "disabled"]),
  tier: z.string().min(1).max(50).optional(),
  // null clears an expiry; omitted leaves it as it is.
  endsAt: z.string().datetime().nullable().optional(),
});

router.put("/admin/organizations/:orgId/modules/:module", async (req, res): Promise<void> => {
  if (!req.session?.isAdmin) {
    res.status(401).json({ error: "Admin access required" });
    return;
  }
  const orgId = parseInt(Array.isArray(req.params.orgId) ? req.params.orgId[0] : req.params.orgId, 10);
  const moduleKey = String(req.params.module);
  if (!isModuleKey(moduleKey)) {
    res.status(404).json({ error: "Unknown module", module: moduleKey });
    return;
  }
  const parsed = setModuleBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [org] = await db.select({ id: organizationsTable.id }).from(organizationsTable).where(eq(organizationsTable.id, orgId));
  if (!org) {
    res.status(404).json({ error: "Organization not found" });
    return;
  }

  const endsAt = parsed.data.endsAt === undefined ? undefined : parsed.data.endsAt === null ? null : new Date(parsed.data.endsAt);
  const [existing] = await db.select().from(orgModulesTable)
    .where(and(eq(orgModulesTable.organizationId, orgId), eq(orgModulesTable.module, moduleKey)));

  const row = existing
    ? (await db.update(orgModulesTable)
        .set({
          status: parsed.data.status,
          ...(parsed.data.tier ? { tier: parsed.data.tier } : {}),
          ...(endsAt === undefined ? {} : { endsAt }),
        })
        .where(eq(orgModulesTable.id, existing.id))
        .returning())[0]
    : (await db.insert(orgModulesTable)
        .values({
          organizationId: orgId,
          module: moduleKey,
          status: parsed.data.status,
          tier: parsed.data.tier ?? "standard",
          ...(endsAt === undefined ? {} : { endsAt }),
        })
        .returning())[0];

  res.json({
    organizationId: orgId,
    module: row.module,
    name: moduleByKey(row.module)?.name ?? row.module,
    status: effectiveStatus(row),
    storedStatus: row.status,
    tier: row.tier,
    endsAt: row.endsAt?.toISOString() ?? null,
  });
});

export default router;
