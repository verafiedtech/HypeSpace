// Module billing: paying switches a module on, cancelling makes it read-only.
// The webhook is signed, so these tests sign their own payloads rather than
// calling Stripe; the outbound checkout request is checked against a local
// stand-in via STRIPE_API_BASE.
// Requires DATABASE_URL (schema already pushed) and a built api-server bundle.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import crypto, { randomUUID } from "node:crypto";
import path from "node:path";
import bcrypt from "bcryptjs";
import pg from "pg";

const packageDir = path.resolve(import.meta.dirname, "..");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const PASSWORD = "correct-horse";
const WEBHOOK_SECRET = "whsec_test_secret";
const PRICE_ID = "price_events_standard_test";
const STRIPE_PORT = 8899;
const closers = [];

const one = async (sql, args) => (await pool.query(sql, args)).rows[0];
const all = async (sql, args) => (await pool.query(sql, args)).rows;

async function startServer(port, env = {}) {
  const child = spawn(process.execPath, ["dist/index.mjs"], {
    cwd: packageDir,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "production",
      SESSION_SECRET: "test",
      ENCRYPTION_KEY: "55".repeat(32),
      APP_BASE_URL: "https://app.example.test",
      ...env,
    },
  });
  closers.push(() => child.kill());
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    if ((await fetch(`http://127.0.0.1:${port}/api/healthz`).catch(() => null))?.ok) return `http://127.0.0.1:${port}`;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server did not start:\n${output.slice(0, 2000)}`);
}

/** Stands in for Stripe's API, recording what was asked of it. */
function startStripeStub(port) {
  const calls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls.push({ path: req.url, form: new URLSearchParams(body), auth: req.headers.authorization });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "cs_test_123",
        url: "https://checkout.stripe.test/session/cs_test_123",
      }));
    });
  });
  closers.push(() => server.close());
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(calls)));
}

let nextIp = 1;
function client(url) {
  let cookie = "";
  const ip = `198.18.0.${nextIp++}`;
  return async (method, route, body, extraHeaders = {}) => {
    const payload = typeof body === "string" ? body : body && JSON.stringify(body);
    const res = await fetch(`${url}/api${route}`, {
      method,
      headers: { "content-type": "application/json", "x-forwarded-proto": "https", "x-forwarded-for": ip, cookie, ...extraHeaders },
      body: payload,
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json };
  };
}

/** Signs a payload the way Stripe does, so the real check runs in these tests. */
function stripeSignature(payload, { secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const signature = crypto.createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

async function sendEvent(url, event, options = {}) {
  const payload = JSON.stringify(event);
  // signature: null means "send no header at all".
  const header = "signature" in options ? options.signature : stripeSignature(payload, options);
  return client(url)("POST", "/billing/webhook", payload, header === null ? {} : { "stripe-signature": header });
}

async function seedOrg(label, { licence = null } = {}) {
  const email = `${label}-${randomUUID().slice(0, 8)}@example.test`;
  const user = await one(
    "insert into users (email, name, password_hash, email_verified) values ($1, $2, $3, true) returning id",
    [email, label, await bcrypt.hash(PASSWORD, 4)],
  );
  const org = await one(
    "insert into organizations (name, slug, owner_id, plan) values ($1, $2, $3, 'agency') returning id",
    [`${label} Co`, `${label}-${randomUUID()}`, user.id],
  );
  await pool.query("insert into team_members (user_id, organization_id, role, status) values ($1, $2, 'owner', 'active')", [user.id, org.id]);
  if (licence) await pool.query("insert into org_modules (organization_id, module, status) values ($1, 'events', $2)", [org.id, licence]);
  return { email, userId: user.id, orgId: org.id };
}

async function signIn(url, email) {
  const c = client(url);
  const res = await c("POST", "/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return c;
}

const licenceOf = (orgId) =>
  one("select status, tier, ends_at from org_modules where organization_id = $1 and module = 'events'", [orgId]);
const subscriptionsOf = (orgId) =>
  all("select provider_subscription_id, status, tier, cancel_at_period_end from subscriptions where organization_id = $1", [orgId]);

const subscriptionEvent = (type, orgId, overrides = {}) => ({
  id: `evt_${randomUUID().slice(0, 8)}`,
  type,
  data: {
    object: {
      id: overrides.subscriptionId ?? `sub_${orgId}`,
      status: overrides.status ?? "active",
      customer: overrides.customer ?? `cus_${orgId}`,
      cancel_at_period_end: overrides.cancelAtPeriodEnd ?? false,
      current_period_end: overrides.currentPeriodEnd ?? Math.floor(Date.now() / 1000) + 30 * 86400,
      metadata: overrides.metadata ?? { organizationId: String(orgId), module: "events", tier: overrides.tier ?? "standard" },
      items: { data: [{ price: { id: PRICE_ID } }] },
    },
  },
});

const newEvent = () => ({
  title: "New", type: "onsite", category: "conference", timezone: "UTC",
  startDate: new Date(Date.now() + 30 * 864e5).toISOString(),
  endDate: new Date(Date.now() + 31 * 864e5).toISOString(),
});

let url, unconfiguredUrl, stripeCalls;

before(async () => {
  stripeCalls = await startStripeStub(STRIPE_PORT);
  url = await startServer(8796, {
    STRIPE_SECRET_KEY: "sk_test_fake",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICE_EVENTS: PRICE_ID,
    STRIPE_API_BASE: `http://127.0.0.1:${STRIPE_PORT}/v1`,
  });
  // A second server with no billing keys at all, to prove the product still
  // works when nobody has set Stripe up.
  unconfiguredUrl = await startServer(8797);
});

after(async () => {
  for (const close of closers) close();
  await pool.end();
});

test("a webhook without a valid signature changes nothing", async () => {
  const org = await seedOrg("unsigned");
  const event = subscriptionEvent("customer.subscription.updated", org.orgId);

  assert.equal((await sendEvent(url, event, { signature: null })).status, 400);
  assert.equal((await sendEvent(url, event, { signature: "t=1,v1=deadbeef" })).status, 400);
  assert.equal((await sendEvent(url, event, { secret: "whsec_wrong" })).status, 400);
  // A captured request cannot be replayed later.
  const stale = await sendEvent(url, event, { timestamp: Math.floor(Date.now() / 1000) - 3600 });
  assert.equal(stale.status, 400);
  assert.match(stale.body.reason, /tolerance/);

  assert.equal(await licenceOf(org.orgId), undefined, "an unverified event must not grant a licence");
});

test("a completed checkout switches the module on", async () => {
  const org = await seedOrg("paying");
  const as = await signIn(url, org.email);

  // Nothing is licensed before paying.
  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 403);

  const res = await sendEvent(url, {
    id: `evt_${randomUUID().slice(0, 8)}`,
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_paid",
        customer: `cus_${org.orgId}`,
        subscription: `sub_${org.orgId}`,
        payment_status: "paid",
        metadata: { organizationId: String(org.orgId), module: "events", tier: "standard" },
      },
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));

  assert.equal((await licenceOf(org.orgId)).status, "active");
  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 200);
  assert.equal((await as("POST", `/organizations/${org.orgId}/events`, newEvent())).status, 201);

  const subs = await subscriptionsOf(org.orgId);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].provider_subscription_id, `sub_${org.orgId}`);
});

test("a failed payment makes the module read-only rather than cutting it off", async () => {
  const org = await seedOrg("pastdue", { licence: "active" });
  const as = await signIn(url, org.email);
  const created = await as("POST", `/organizations/${org.orgId}/events`, newEvent());
  assert.equal(created.status, 201);

  const res = await sendEvent(url, subscriptionEvent("customer.subscription.updated", org.orgId, { status: "past_due" }));
  assert.equal(res.status, 200);

  assert.equal((await licenceOf(org.orgId)).status, "read_only");
  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 200, "their data stays in view");
  assert.equal((await as("POST", `/organizations/${org.orgId}/events`, newEvent())).status, 403);
  assert.ok(await one("select id from events where id = $1", [created.body.id]), "nothing is deleted");
});

test("cancelling makes the module read-only and keeps the data", async () => {
  const org = await seedOrg("cancelling", { licence: "active" });
  const as = await signIn(url, org.email);
  const created = await as("POST", `/organizations/${org.orgId}/events`, newEvent());

  const res = await sendEvent(url, subscriptionEvent("customer.subscription.deleted", org.orgId, { status: "canceled" }));
  assert.equal(res.status, 200);

  assert.equal((await licenceOf(org.orgId)).status, "read_only");
  assert.equal((await as("GET", `/organizations/${org.orgId}/events/${created.body.id}`)).status, 200);
  assert.equal((await as("DELETE", `/organizations/${org.orgId}/events/${created.body.id}`)).status, 403);
  assert.equal((await subscriptionsOf(org.orgId))[0].status, "canceled");
});

test("paying again switches the module back on", async () => {
  const org = await seedOrg("returning");
  await sendEvent(url, subscriptionEvent("customer.subscription.updated", org.orgId, { status: "canceled" }));
  assert.equal((await licenceOf(org.orgId)).status, "read_only");

  await sendEvent(url, subscriptionEvent("customer.subscription.updated", org.orgId, { status: "active" }));
  const licence = await licenceOf(org.orgId);
  assert.equal(licence.status, "active");
  assert.equal(licence.ends_at, null, "an active licence has no end date hanging over it");

  const as = await signIn(url, org.email);
  assert.equal((await as("POST", `/organizations/${org.orgId}/events`, newEvent())).status, 201);
});

test("the same event delivered twice is handled once", async () => {
  const org = await seedOrg("repeated");
  const event = subscriptionEvent("customer.subscription.updated", org.orgId, { status: "active" });

  assert.equal((await sendEvent(url, event)).status, 200);
  assert.equal((await sendEvent(url, event)).status, 200);

  assert.equal((await subscriptionsOf(org.orgId)).length, 1);
  assert.equal((await licenceOf(org.orgId)).status, "active");
});

test("an event naming no organization we know is acknowledged but changes nothing", async () => {
  const org = await seedOrg("unmatched");

  // Stripe retries anything that is not a 2xx, so an event we will never act
  // on still has to be acknowledged.
  const unknownOrg = await sendEvent(url, subscriptionEvent("customer.subscription.updated", org.orgId, {
    subscriptionId: "sub_unknown_org", metadata: { organizationId: "99999999", module: "events" },
  }));
  assert.equal(unknownOrg.status, 200);

  const unknownModule = await sendEvent(url, subscriptionEvent("customer.subscription.updated", org.orgId, {
    subscriptionId: "sub_unknown_module", metadata: { organizationId: String(org.orgId), module: "not-a-module" },
  }));
  assert.equal(unknownModule.status, 200);

  const noMetadata = await sendEvent(url, subscriptionEvent("customer.subscription.updated", org.orgId, {
    subscriptionId: "sub_never_seen", metadata: {},
  }));
  assert.equal(noMetadata.status, 200);

  assert.equal(await licenceOf(org.orgId), undefined);
  assert.equal((await subscriptionsOf(org.orgId)).length, 0);
});

test("a subscription that was never completed grants nothing", async () => {
  const org = await seedOrg("incomplete");
  const res = await sendEvent(url, subscriptionEvent("customer.subscription.created", org.orgId, { status: "incomplete" }));
  assert.equal(res.status, 200);
  assert.equal(await licenceOf(org.orgId), undefined, "an unpaid signup must not switch the module on");
});

test("checkout asks for the right subscription and hands back the payment link", async () => {
  const org = await seedOrg("checkout");
  const as = await signIn(url, org.email);
  const before = stripeCalls.length;

  const res = await as("POST", `/organizations/${org.orgId}/billing/checkout`, { module: "events" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.checkoutUrl, "https://checkout.stripe.test/session/cs_test_123");

  const call = stripeCalls[before];
  assert.ok(call, "no request reached the payment provider");
  assert.equal(call.path, "/v1/checkout/sessions");
  assert.equal(call.auth, "Bearer sk_test_fake");
  assert.equal(call.form.get("mode"), "subscription");
  assert.equal(call.form.get("line_items[0][price]"), PRICE_ID);
  // The webhook has to be able to name the organization and module.
  assert.equal(call.form.get("metadata[organizationId]"), String(org.orgId));
  assert.equal(call.form.get("metadata[module]"), "events");
  assert.equal(call.form.get("subscription_data[metadata][organizationId]"), String(org.orgId));
  assert.match(call.form.get("success_url"), /^https:\/\/app\.example\.test\//);

  assert.equal((await as("POST", `/organizations/${org.orgId}/billing/checkout`, { module: "not-a-module" })).status, 404);
});

test("an organization that already pays keeps one customer record", async () => {
  const org = await seedOrg("onecustomer");
  await sendEvent(url, subscriptionEvent("customer.subscription.updated", org.orgId, { customer: "cus_existing" }));
  const as = await signIn(url, org.email);

  const before = stripeCalls.length;
  assert.equal((await as("POST", `/organizations/${org.orgId}/billing/checkout`, { module: "events" })).status, 201);
  assert.equal(stripeCalls[before].form.get("customer"), "cus_existing");

  const portal = await as("POST", `/organizations/${org.orgId}/billing/portal`);
  assert.equal(portal.status, 200, JSON.stringify(portal.body));
  assert.equal(stripeCalls[stripeCalls.length - 1].path, "/v1/billing_portal/sessions");
});

test("billing is admin-only, and reports what is paid for", async () => {
  const org = await seedOrg("adminonly", { licence: "active" });
  const member = await one(
    "insert into users (email, name, password_hash, email_verified) values ($1, 'Member', $2, true) returning id",
    [`member-${randomUUID().slice(0, 8)}@example.test`, await bcrypt.hash(PASSWORD, 4)],
  );
  await pool.query("insert into team_members (user_id, organization_id, role, status) values ($1, $2, 'manager', 'active')", [member.id, org.orgId]);
  const memberEmail = (await one("select email from users where id = $1", [member.id])).email;

  const asManager = await signIn(url, memberEmail);
  for (const [method, route, body] of [
    ["GET", `/organizations/${org.orgId}/billing`],
    ["POST", `/organizations/${org.orgId}/billing/checkout`, { module: "events" }],
    ["POST", `/organizations/${org.orgId}/billing/portal`],
  ]) {
    assert.equal((await asManager(method, route, body)).status, 403, `${method} ${route}`);
  }

  const asOwner = await signIn(url, org.email);
  await sendEvent(url, subscriptionEvent("customer.subscription.updated", org.orgId, { status: "active", tier: "standard" }));
  const view = await asOwner("GET", `/organizations/${org.orgId}/billing`);
  assert.equal(view.status, 200);
  assert.equal(view.body.configured, true);
  const events = view.body.modules.find((m) => m.key === "events");
  assert.equal(events.licenceStatus, "active");
  assert.equal(events.purchasable, true);
  assert.equal(events.subscription.status, "active");
});

test("with no payment keys the product still runs and says so plainly", async () => {
  const org = await seedOrg("nokeys", { licence: "active" });
  const as = await signIn(unconfiguredUrl, org.email);

  // The module still works — a self-hosted installation need not use Stripe.
  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 200);

  const checkout = await as("POST", `/organizations/${org.orgId}/billing/checkout`, { module: "events" });
  assert.equal(checkout.status, 503);
  assert.equal(checkout.body.error, "BILLING_NOT_CONFIGURED");
  assert.equal((await as("POST", `/organizations/${org.orgId}/billing/portal`)).status, 503);
  assert.equal((await as("GET", `/organizations/${org.orgId}/billing`)).body.configured, false);

  // And an unverifiable webhook is refused rather than trusted.
  const hook = await sendEvent(unconfiguredUrl, subscriptionEvent("customer.subscription.updated", org.orgId));
  assert.equal(hook.status, 503);
  assert.equal((await licenceOf(org.orgId)).status, "active", "the licence an admin set is untouched");
});
