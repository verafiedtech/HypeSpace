import { Router, type IRouter } from "express";
import { db, organizationsTable, orgModulesTable, subscriptionsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  applySubscription,
  isBillingConfigured,
  priceIdFor,
  purchasableModules,
  stripeRequest,
  stripeWebhookSecret,
  subscriptionOwner,
  verifyStripeSignature,
} from "../lib/billing";
import { MODULES, effectiveStatus, isModuleKey, moduleByKey } from "../lib/modules";
import { getAppBaseUrl } from "../lib/app-url";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const orgIdOf = (raw: string | string[]) => parseInt(Array.isArray(raw) ? raw[0] : raw, 10);

/**
 * Billing for modules. Paying switches a module on and cancelling makes it
 * read-only — both by writing the same org_modules row the API already checks,
 * so there is one gate rather than a second opinion about access.
 */

// GET /organizations/:orgId/billing — what is paid for and what can be bought
router.get("/organizations/:orgId/billing", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);

  const subs = await db.select().from(subscriptionsTable).where(eq(subscriptionsTable.organizationId, orgId));
  const licences = await db.select().from(orgModulesTable).where(eq(orgModulesTable.organizationId, orgId));
  const purchasable = purchasableModules();

  res.json({
    configured: isBillingConfigured(),
    modules: MODULES.map((mod) => {
      const sub = subs.find((s) => s.module === mod.key);
      const licence = licences.find((l) => l.module === mod.key);
      return {
        key: mod.key,
        name: mod.name,
        licenceStatus: effectiveStatus(licence),
        // Whether a price exists for it, not whether this org has paid.
        purchasable: purchasable.some((p) => p.module === mod.key),
        subscription: sub
          ? {
              status: sub.status,
              tier: sub.tier,
              cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
              currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
            }
          : null,
      };
    }),
  });
});

const checkoutBody = z.object({
  module: z.string().min(1),
  tier: z.string().min(1).max(50).default("standard"),
});

// POST /organizations/:orgId/billing/checkout — start paying for a module
router.post("/organizations/:orgId/billing/checkout", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  const parsed = checkoutBody.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  const { module, tier } = parsed.data;

  if (!isModuleKey(module)) { res.status(404).json({ error: "Unknown module", module }); return; }
  if (!isBillingConfigured()) {
    res.status(503).json({
      error: "BILLING_NOT_CONFIGURED",
      message: "Online payment is not set up for this installation. Ask the platform administrator to enable the module.",
    });
    return;
  }
  const priceId = priceIdFor(module, tier);
  if (!priceId) {
    res.status(503).json({
      error: "PRICE_NOT_CONFIGURED",
      message: `No price is configured for ${moduleByKey(module)?.name ?? module} (${tier}).`,
    });
    return;
  }

  const [org] = await db.select().from(organizationsTable).where(eq(organizationsTable.id, orgId));
  if (!org) { res.status(404).json({ error: "Organization not found" }); return; }

  // Reuse the customer we already know, so one organization is one customer
  // with one payment method however many modules it buys.
  const [existing] = await db
    .select({ customerId: subscriptionsTable.providerCustomerId })
    .from(subscriptionsTable)
    .where(and(eq(subscriptionsTable.organizationId, orgId), eq(subscriptionsTable.provider, "stripe")))
    .limit(1);

  const baseUrl = getAppBaseUrl(req);
  try {
    const session = await stripeRequest<{ id: string; url: string }>("/checkout/sessions", {
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": 1,
      success_url: `${baseUrl}/settings?billing=success`,
      cancel_url: `${baseUrl}/settings?billing=cancelled`,
      client_reference_id: String(orgId),
      customer: existing?.customerId ?? undefined,
      // Carried back on the webhook, so the event names the organization and
      // module rather than being matched by guesswork.
      "metadata[organizationId]": String(orgId),
      "metadata[module]": module,
      "metadata[tier]": tier,
      "subscription_data[metadata][organizationId]": String(orgId),
      "subscription_data[metadata][module]": module,
      "subscription_data[metadata][tier]": tier,
    });
    res.status(201).json({ checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    req.log.error({ err, orgId, module }, "Stripe checkout session failed");
    res.status(502).json({ error: "BILLING_UNAVAILABLE", message: (err as Error).message });
  }
});

// POST /organizations/:orgId/billing/portal — manage or cancel an existing plan
router.post("/organizations/:orgId/billing/portal", async (req, res): Promise<void> => {
  const orgId = orgIdOf(req.params.orgId);
  if (!isBillingConfigured()) {
    res.status(503).json({ error: "BILLING_NOT_CONFIGURED", message: "Online payment is not set up for this installation." });
    return;
  }
  const [existing] = await db
    .select({ customerId: subscriptionsTable.providerCustomerId })
    .from(subscriptionsTable)
    .where(and(eq(subscriptionsTable.organizationId, orgId), eq(subscriptionsTable.provider, "stripe")))
    .limit(1);
  if (!existing?.customerId) {
    res.status(404).json({ error: "NO_SUBSCRIPTION", message: "This organization has nothing to manage yet." });
    return;
  }

  try {
    const session = await stripeRequest<{ url: string }>("/billing_portal/sessions", {
      customer: existing.customerId,
      return_url: `${getAppBaseUrl(req)}/settings`,
    });
    res.json({ portalUrl: session.url });
  } catch (err) {
    req.log.error({ err, orgId }, "Stripe billing portal failed");
    res.status(502).json({ error: "BILLING_UNAVAILABLE", message: (err as Error).message });
  }
});

// --- Webhook ---------------------------------------------------------------
// Unauthenticated by design: Stripe signs the request, and the signature is the
// only thing trusted here. The raw bytes are kept by app.ts for this path.

interface StripeSubscriptionObject {
  id?: string;
  status?: string;
  customer?: string;
  cancel_at_period_end?: boolean;
  current_period_end?: number;
  metadata?: Record<string, string>;
  items?: { data?: { price?: { id?: string } }[] };
}

interface StripeCheckoutSession {
  id?: string;
  customer?: string;
  subscription?: string;
  payment_status?: string;
  metadata?: Record<string, string>;
}

/**
 * The organization and module an event is about, from its metadata or from our
 * own records. The organization is confirmed to exist: metadata is whatever
 * was set when the checkout was created, and an id that no longer resolves
 * must leave the event unhandled rather than fail, or the provider will retry
 * it for days.
 */
async function resolveTarget(
  metadata: Record<string, string> | undefined,
  subscriptionId: string | undefined,
): Promise<{ organizationId: number; module: string; tier: string } | null> {
  const fromMetadata = Number(metadata?.organizationId);
  const moduleKey = metadata?.module;
  if (Number.isFinite(fromMetadata) && fromMetadata > 0 && moduleKey && isModuleKey(moduleKey)) {
    const [org] = await db
      .select({ id: organizationsTable.id })
      .from(organizationsTable)
      .where(eq(organizationsTable.id, fromMetadata))
      .limit(1);
    if (org) return { organizationId: fromMetadata, module: moduleKey, tier: metadata?.tier || "standard" };
    logger.warn({ organizationId: fromMetadata }, "Billing event names an organization that does not exist");
  }
  if (subscriptionId) return subscriptionOwner(subscriptionId);
  return null;
}

router.post("/billing/webhook", async (req, res): Promise<void> => {
  const secret = stripeWebhookSecret();
  if (!secret) {
    // Nothing can be verified, so nothing is trusted.
    res.status(503).json({ error: "BILLING_NOT_CONFIGURED" });
    return;
  }

  const raw = (req as { rawBody?: Buffer }).rawBody;
  if (!raw) {
    logger.error("Stripe webhook received without a raw body — check the body parser");
    res.status(400).json({ error: "Raw body unavailable" });
    return;
  }

  const check = verifyStripeSignature(raw, req.header("stripe-signature"), secret);
  if (!check.ok) {
    logger.warn({ reason: check.reason }, "Rejected a Stripe webhook");
    res.status(400).json({ error: "Invalid signature", reason: check.reason });
    return;
  }

  const event = req.body as { id?: string; type?: string; data?: { object?: unknown } };
  const type = event.type ?? "";

  try {
    if (type === "checkout.session.completed") {
      const session = (event.data?.object ?? {}) as StripeCheckoutSession;
      const paid = session.payment_status === "paid" || session.payment_status === "no_payment_required";
      const target = await resolveTarget(session.metadata, session.subscription);
      if (target && paid) {
        await applySubscription({
          ...target,
          status: "active",
          customerId: session.customer ?? null,
          subscriptionId: session.subscription ?? null,
        });
      } else {
        logger.warn({ eventId: event.id, type, paid, resolved: Boolean(target) }, "Checkout event made no licence change");
      }
    } else if (type.startsWith("customer.subscription.")) {
      const sub = (event.data?.object ?? {}) as StripeSubscriptionObject;
      // A deletion arrives with status "canceled"; trust the object either way.
      const status = type === "customer.subscription.deleted" ? sub.status ?? "canceled" : sub.status ?? "";
      const target = await resolveTarget(sub.metadata, sub.id);
      if (target && status) {
        await applySubscription({
          ...target,
          tier: sub.metadata?.tier || target.tier,
          status,
          customerId: sub.customer ?? null,
          subscriptionId: sub.id ?? null,
          priceId: sub.items?.data?.[0]?.price?.id ?? null,
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          currentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end * 1000) : null,
        });
      } else {
        logger.warn({ eventId: event.id, type, resolved: Boolean(target) }, "Subscription event made no licence change");
      }
    } else {
      logger.debug({ eventId: event.id, type }, "Stripe event ignored");
    }
  } catch (err) {
    // A 500 makes Stripe retry, which is what we want for a transient failure.
    logger.error({ err, eventId: event.id, type }, "Stripe webhook handling failed");
    res.status(500).json({ error: "Webhook handling failed" });
    return;
  }

  // Everything verified is acknowledged, known or not: a non-2xx would have
  // Stripe retry an event we are never going to act on.
  res.json({ received: true, type });
});

export default router;
