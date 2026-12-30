import { db, orgModulesTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { logger } from "./logger";
import { effectiveStatus, type ModuleStatus } from "./modules";

/**
 * Modules a newly created organization starts with. Until billing drives
 * licensing (and for every org that existed before modules did), Events is
 * granted on sign-up so the product behaves as it always has.
 */
export const DEFAULT_MODULES = ["events"] as const;

/**
 * Grants the default modules to an organization. Safe to call twice: an
 * existing licence is left exactly as it is, so this never re-enables a module
 * an admin turned off.
 */
export async function grantDefaultModules(organizationId: number): Promise<void> {
  try {
    await db
      .insert(orgModulesTable)
      .values(DEFAULT_MODULES.map((module) => ({ organizationId, module })))
      .onConflictDoNothing({ target: [orgModulesTable.organizationId, orgModulesTable.module] });
  } catch (err) {
    // Sign-up must not fail because of this; the backfill below repairs it.
    logger.error({ err, organizationId }, "Failed to grant default modules");
  }
}

/**
 * Gives every organization that has no Events licence an active one. Run after
 * `db push` when deploying modules for the first time; without it, existing
 * customers would find the product switched off.
 */
export async function backfillDefaultModules(): Promise<number> {
  const result = await db.execute(sql`
    insert into org_modules (organization_id, module)
    select o.id, ${DEFAULT_MODULES[0]} from organizations o
    on conflict (organization_id, module) do nothing
  `);
  return result.rowCount ?? 0;
}

/**
 * A module's licence status for one organization. The gate in routes/index.ts
 * covers every /organizations/:orgId route; this is for the handful of routes
 * outside it that still act on a module's data — public RSVP, tracking — where
 * the org has to be looked up from the record itself.
 */
export async function moduleStatusFor(organizationId: number, module: string): Promise<ModuleStatus> {
  const [licence] = await db
    .select({ status: orgModulesTable.status, endsAt: orgModulesTable.endsAt })
    .from(orgModulesTable)
    .where(and(eq(orgModulesTable.organizationId, organizationId), eq(orgModulesTable.module, module)))
    .limit(1);
  return effectiveStatus(licence);
}
