import { pgTable, text, serial, timestamp, integer, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";

/**
 * Which platform modules an organization has. This is the licence record: the
 * API refuses a module's routes unless the org has an active row here, so a
 * module is switched on by inserting one, not by a feature flag in the client.
 *
 * status:
 *   active     full access
 *   read_only  the module's data can be read but not changed (a lapsed licence)
 *   disabled   no access at all; the data is kept
 *
 * endsAt in the past is treated as read_only, whatever status says, so an
 * expiring licence lapses on its own.
 */
export const orgModulesTable = pgTable("org_modules", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  // A key from the catalogue in api-server/src/lib/modules.ts, e.g. "events".
  module: text("module").notNull(),
  tier: text("tier").notNull().default("standard"),
  status: text("status").notNull().default("active"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  unique("org_modules_org_module_unique").on(table.organizationId, table.module),
]);

export const insertOrgModuleSchema = createInsertSchema(orgModulesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertOrgModule = z.infer<typeof insertOrgModuleSchema>;
export type OrgModule = typeof orgModulesTable.$inferSelect;
