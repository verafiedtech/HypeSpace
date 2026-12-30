import crypto from "node:crypto";
import { db, orgModulesTable, subscriptionsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { logger } from "./logger";
import { moduleByKey } from "./modules";

/**
 * Billing for modules.
 *
 * Paying switches a module on and cancelling makes it read-only. The only
 * thing that decides access is still org_modules; this maps a payment
 * provider's subscription state onto it, so there is one gate, not two.
 *
 * Stripe's REST API is called directly with fetch — the requests are
 * form-encoded and few, so the SDK would be a dependency for no gain.
 */

// Overridable so the request shape can be checked against a local stand-in
// (Stripe's own stripe-mock, or a fake in the tests) without calling Stripe.
const STRIPE_API = process.env.STRIPE_API_BASE?.replace(/\/$/, "") || "https://api.stripe.com/v1";

export function stripeSecretKey(): string | undefined {
  return process.env.STRIPE_SECRET_KEY || undefined;
}

export function stripeWebhookSecret(): string | undefined {
  return process.env.STRIPE_WEBHOOK_SECRET || undefined;
}

/** Billing is off unless both the key and the webhook secret are present. */
export function isBillingConfigured(): boolean {
  return Boolean(stripeSecretKey() && stripeWebhookSecret());
}

/**
 * The price to charge for a module and tier, from the environment:
 *   STRIPE_PRICE_EVENTS_PRO, or STRIPE_PRICE_EVENTS for every tier.
 * Prices live in Stripe, not in this codebase, so changing one is not a deploy.
 */
export function priceIdFor(module: string, tier: string): string | undefined {
  const key = module.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const tierKey = tier.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  return process.env[`STRIPE_PRICE_${key}_${tierKey}`] || process.env[`STRIPE_PRICE_${key}`] || undefined;
}

/** Which modules can actually be bought right now. */
export function purchasableModules(): { module: string; tier: string; priceId: string }[] {
  const out: { module: string; tier: string; priceId: string }[] = [];
  for (const mod of (moduleByKey("events") ? [moduleByKey("events")!] : [])) {
    const priceId = priceIdFor(mod.key, "standard");
    if (priceId) out.push({ module: mod.key, tier: "standard", priceId });
  }
  return out;
}

type Form = Record<string, string | number | boolean | undefined>;

/** A form-encoded call to Stripe. Throws with Stripe's own message on failure. */
export async function stripeRequest<T = Record<string, unknown>>(path: string, form?: Form, method = "POST"): Promise<T> {
  const key = stripeSecretKey();
  if (!key) throw new Error("Stripe is not configured");

  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form ?? {})) {
    if (v !== undefined) body.append(k, String(v));
  }

  const res = await fetch(`${STRIPE_API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/x-www-form-urlencoded",
      // Stripe pins behaviour to a version; without one it uses the account's.
      ...(process.env.STRIPE_API_VERSION ? { "stripe-version": process.env.STRIPE_API_VERSION } : {}),
    },
    body: method === "GET" ? undefined : body,
  });
  const json = (await res.json()) as { error?: { message?: string } };
  if (!res.ok) {
    throw new Error(json.error?.message ?? `Stripe request failed (${res.status})`);
  }
  return json as T;
}

/**
 * Checks a Stripe webhook signature: HMAC-SHA256 over "<timestamp>.<body>",
 * compared in constant time, with a tolerance window so a captured request
 * cannot be replayed indefinitely.
 *
 * Verified against the exact bytes Stripe sent — app.ts keeps the raw body for
 * this route, because re-serialising the parsed JSON would change them.
 */
export function verifyStripeSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
  toleranceSeconds = 300,
): { ok: true } | { ok: false; reason: string } {
  if (!signatureHeader) return { ok: false, reason: "missing signature" };

  const parts = new Map<string, string[]>();
  for (const piece of signatureHeader.split(",")) {
    const [k, v] = piece.split("=", 2);
    if (!k || !v) continue;
    parts.set(k.trim(), [...(parts.get(k.trim()) ?? []), v.trim()]);
  }

  const timestamp = parts.get("t")?.[0];
  const signatures = parts.get("v1") ?? [];
  if (!timestamp || signatures.length === 0) return { ok: false, reason: "malformed signature" };

  const age = Math.floor(Date.now() / 1000) - Number(timestamp);
  if (!Number.isFinite(age) || Math.abs(age) > toleranceSeconds) {
    return { ok: false, reason: "timestamp outside tolerance" };
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${typeof rawBody === "string" ? rawBody : rawBody.toString("utf8")}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");

  // Stripe may send several v1 signatures while a secret is being rotated.
  for (const candidate of signatures) {
    const candidateBuf = Buffer.from(candidate, "utf8");
    if (candidateBuf.length === expectedBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
      return { ok: true };
    }
  }
  return { ok: false, reason: "signature mismatch" };
}

export type LicenceStatus = "active" | "read_only" | "disabled";

/**
 * What a provider's subscription status means for access.
 *
 * Paying is active. A failed payment is read-only rather than cut off, so a
 * customer whose card expired keeps their data in view while they fix it.
 * Cancelling is read-only too: nothing is deleted. A subscription that was
 * never completed grants nothing, so it leaves the licence alone.
 */
export function licenceStatusFor(subscriptionStatus: string): LicenceStatus | null {
  switch (subscriptionStatus) {
    case "active":
    case "trialing":
      return "active";
    case "past_due":
    case "unpaid":
    case "canceled":
    case "incomplete_expired":
      return "read_only";
    case "incomplete":
    case "paused":
      return null;
    default:
      return null;
  }
}

export interface SubscriptionFacts {
  organizationId: number;
  module: string;
  tier: string;
  status: string;
  customerId?: string | null;
  subscriptionId?: string | null;
  priceId?: string | null;
  cancelAtPeriodEnd?: boolean;
  currentPeriodEnd?: Date | null;
}

/**
 * Stores a subscription and moves the module's licence to match. Keyed on the
 * provider's subscription id, so a webhook delivered twice is harmless.
 */
export async function applySubscription(facts: SubscriptionFacts): Promise<{ licence: LicenceStatus | null }> {
  const values = {
    organizationId: facts.organizationId,
    module: facts.module,
    tier: facts.tier,
    provider: "stripe",
    providerCustomerId: facts.customerId ?? null,
    providerSubscriptionId: facts.subscriptionId ?? null,
    providerPriceId: facts.priceId ?? null,
    status: facts.status,
    cancelAtPeriodEnd: facts.cancelAtPeriodEnd ?? false,
    currentPeriodEnd: facts.currentPeriodEnd ?? null,
  };

  if (facts.subscriptionId) {
    await db
      .insert(subscriptionsTable)
      .values(values)
      .onConflictDoUpdate({
        target: [subscriptionsTable.provider, subscriptionsTable.providerSubscriptionId],
        set: {
          organizationId: values.organizationId,
          module: values.module,
          tier: values.tier,
          providerCustomerId: values.providerCustomerId,
          providerPriceId: values.providerPriceId,
          status: values.status,
          cancelAtPeriodEnd: values.cancelAtPeriodEnd,
          currentPeriodEnd: values.currentPeriodEnd,
        },
      });
  }

  const licence = licenceStatusFor(facts.status);
  if (!licence) return { licence: null };

  // The licence row is the thing the API checks; billing writes it, and the
  // admin override from the module tools writes the same column.
  const [existing] = await db
    .select({ id: orgModulesTable.id })
    .from(orgModulesTable)
    .where(and(eq(orgModulesTable.organizationId, facts.organizationId), eq(orgModulesTable.module, facts.module)))
    .limit(1);

  if (existing) {
    await db
      .update(orgModulesTable)
      .set({ status: licence, tier: facts.tier, endsAt: licence === "active" ? null : facts.currentPeriodEnd ?? null })
      .where(eq(orgModulesTable.id, existing.id));
  } else {
    await db.insert(orgModulesTable).values({
      organizationId: facts.organizationId,
      module: facts.module,
      tier: facts.tier,
      status: licence,
      endsAt: licence === "active" ? null : facts.currentPeriodEnd ?? null,
    });
  }

  logger.info(
    { organizationId: facts.organizationId, module: facts.module, subscriptionStatus: facts.status, licence },
    "Module licence updated from billing",
  );
  return { licence };
}

/** The organization and module a subscription already belongs to. */
export async function subscriptionOwner(subscriptionId: string): Promise<{ organizationId: number; module: string; tier: string } | null> {
  const [row] = await db
    .select({ organizationId: subscriptionsTable.organizationId, module: subscriptionsTable.module, tier: subscriptionsTable.tier })
    .from(subscriptionsTable)
    .where(and(eq(subscriptionsTable.provider, "stripe"), eq(subscriptionsTable.providerSubscriptionId, subscriptionId)))
    .limit(1);
  return row ?? null;
}
