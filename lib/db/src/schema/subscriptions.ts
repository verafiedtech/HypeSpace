import { pgTable, text, serial, timestamp, integer, boolean, unique, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { organizationsTable } from "./organizations";

/**
 * What an organization pays for, as the payment provider sees it. One row per
 * module subscription; org_modules is still what the API checks, and this is
 * what writes it — a provider's webhook is the only thing that should normally
 * switch a paid module on or off.
 *
 * status holds the provider's own value (active, trialing, past_due, unpaid,
 * canceled, incomplete...), so the mapping to a licence lives in one place in
 * lib/billing.ts rather than being baked into the stored data.
 */
export const subscriptionsTable = pgTable("subscriptions", {
  id: serial("id").primaryKey(),
  organizationId: integer("organization_id").notNull().references(() => organizationsTable.id),
  module: text("module").notNull(),
  tier: text("tier").notNull().default("standard"),
  provider: text("provider").notNull().default("stripe"),
  providerCustomerId: text("provider_customer_id"),
  providerSubscriptionId: text("provider_subscription_id"),
  providerPriceId: text("provider_price_id"),
  status: text("status").notNull(),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  // A provider's subscription id identifies the row, so a webhook delivered
  // twice updates rather than duplicates.
  unique("subscriptions_provider_subscription_unique").on(table.provider, table.providerSubscriptionId),
  index("subscriptions_org_module_idx").on(table.organizationId, table.module),
]);

export const insertSubscriptionSchema = createInsertSchema(subscriptionsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertSubscription = z.infer<typeof insertSubscriptionSchema>;
export type Subscription = typeof subscriptionsTable.$inferSelect;
