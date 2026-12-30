// Module licensing: the org_modules table decides what an organization can
// reach, in the API as well as the app. Runs the built server in production
// mode against a real Postgres.
// Requires DATABASE_URL (schema already pushed) and a built api-server bundle.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import bcrypt from "bcryptjs";
import pg from "pg";

const packageDir = path.resolve(import.meta.dirname, "..");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const PASSWORD = "correct-horse";
const ADMIN_EMAIL = "admin@example.test";
const ADMIN_PASSWORD = "admin-pass-for-tests";
const closers = [];

const one = async (sql, args) => (await pool.query(sql, args)).rows[0];

async function startServer(port) {
  const child = spawn(process.execPath, ["dist/index.mjs"], {
    cwd: packageDir,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "production",
      SESSION_SECRET: "test",
      ENCRYPTION_KEY: "33".repeat(32),
      ADMIN_EMAIL,
      ADMIN_PASSWORD,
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

let nextIp = 1;
function client(url) {
  let cookie = "";
  const ip = `203.0.113.${nextIp++}`;
  return async (method, route, body) => {
    const res = await fetch(`${url}/api${route}`, {
      method,
      headers: { "content-type": "application/json", "x-forwarded-proto": "https", "x-forwarded-for": ip, cookie },
      body: body && JSON.stringify(body),
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json };
  };
}

/** An org with an owner who is signed in, plus an event. */
async function seedOrg(label, { licence = "active" } = {}) {
  const email = `${label}-${randomUUID().slice(0, 8)}@example.test`;
  const user = await one(
    "insert into users (email, name, password_hash, email_verified) values ($1, $2, $3, true) returning id",
    [email, label, await bcrypt.hash(PASSWORD, 4)],
  );
  const org = await one(
    "insert into organizations (name, slug, owner_id, plan) values ($1, $2, $3, 'agency') returning id",
    [label, `${label}-${randomUUID()}`, user.id],
  );
  await pool.query("insert into team_members (user_id, organization_id, role, status) values ($1, $2, 'owner', 'active')", [user.id, org.id]);
  if (licence) {
    await pool.query("insert into org_modules (organization_id, module, status) values ($1, 'events', $2)", [org.id, licence]);
  }
  const event = await one(
    `insert into events (organization_id, title, slug, status, start_date, end_date)
     values ($1, $2, $3, 'published', now() + interval '10 days', now() + interval '11 days') returning id, slug`,
    [org.id, `${label} event`, `${label}-${randomUUID().slice(0, 8)}`],
  );
  return { email, userId: user.id, orgId: org.id, eventId: event.id, slug: event.slug };
}

async function signIn(url, email) {
  const c = client(url);
  const res = await c("POST", "/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return c;
}

const licenceOf = (orgId) =>
  one("select status, ends_at from org_modules where organization_id = $1 and module = 'events'", [orgId]);

const newEvent = () => ({
  title: "New", type: "onsite", category: "conference", timezone: "UTC",
  startDate: new Date(Date.now() + 30 * 864e5).toISOString(),
  endDate: new Date(Date.now() + 31 * 864e5).toISOString(),
});

let url, admin;
/** Created before the server boots, with no licence — the startup backfill should grant one. */
let legacy;

before(async () => {
  legacy = await seedOrg("legacy", { licence: null });
  url = await startServer(8794);

  admin = client(url);
  const res = await admin("POST", "/admin/login", { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  assert.equal(res.status, 200, `admin login failed: ${JSON.stringify(res.body)}`);
});

after(async () => {
  for (const close of closers) close();
  await pool.end();
});

test("the launcher lists every module with this org's licence status", async () => {
  const org = await seedOrg("launcher");
  const as = await signIn(url, org.email);
  const res = await as("GET", `/organizations/${org.orgId}/modules`);
  assert.equal(res.status, 200);

  const events = res.body.modules.find((m) => m.key === "events");
  assert.ok(events, `events module missing: ${JSON.stringify(res.body)}`);
  assert.equal(events.status, "active");
  assert.equal(events.enabled, true);
  assert.ok(events.name && events.description && events.path, "the launcher needs a name, description and path");
  assert.ok(events.nav.some((n) => n.path === "/events"), "the module should carry its own nav");
});

test("a new organization is granted its default modules", async () => {
  const org = await seedOrg("granting");
  const as = await signIn(url, org.email);

  const created = await as("POST", "/organizations", { name: "Second Co", slug: `second-${randomUUID()}` });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  assert.equal((await licenceOf(created.body.id))?.status, "active");
  assert.equal((await as("GET", `/organizations/${created.body.id}/events`)).status, 200);
});

test("registering grants the new organization its default modules", async () => {
  const email = `signup-${randomUUID().slice(0, 8)}@example.test`;
  const reg = await client(url)("POST", "/auth/register", {
    email, password: PASSWORD, name: "Signup Person", company: "Signup Co",
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const org = await one("select id from organizations where owner_id = (select id from users where email = $1)", [email]);
  assert.equal((await licenceOf(org.id))?.status, "active");
});

test("an organization that predates modules is granted one at startup", async () => {
  // The licence row did not exist when the server booted; the backfill adds it.
  let licence = null;
  for (let i = 0; i < 40 && !licence; i++) {
    licence = await licenceOf(legacy.orgId);
    if (!licence) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(licence, "the startup backfill did not grant the Events licence");
  assert.equal(licence.status, "active");
});

test("with Events disabled, the module's API is blocked but the platform core still works", async () => {
  const org = await seedOrg("disabled", { licence: "disabled" });
  const as = await signIn(url, org.email);

  for (const [method, route, body] of [
    ["GET", `/organizations/${org.orgId}/events`],
    ["GET", `/organizations/${org.orgId}/events/${org.eventId}`],
    ["POST", `/organizations/${org.orgId}/events`, newEvent()],
    ["DELETE", `/organizations/${org.orgId}/events/${org.eventId}`],
    ["GET", `/organizations/${org.orgId}/campaigns`],
    ["GET", `/organizations/${org.orgId}/social-posts`],
    ["GET", `/organizations/${org.orgId}/dashboard`],
    ["GET", `/organizations/${org.orgId}/calendar/events`],
  ]) {
    const res = await as(method, route, body);
    assert.equal(res.status, 403, `${method} ${route} -> ${res.status}`);
    assert.equal(res.body.error, "MODULE_UNAVAILABLE");
    assert.equal(res.body.module, "events");
  }

  // Nothing was deleted, and the organization itself is still usable.
  assert.ok(await one("select id from events where id = $1", [org.eventId]));
  for (const route of [
    `/organizations/${org.orgId}`,
    `/organizations/${org.orgId}/team`,
    `/organizations/${org.orgId}/plan`,
    `/organizations/${org.orgId}/modules`,
  ]) {
    assert.equal((await as("GET", route)).status, 200, `core route ${route} should still work`);
  }
  assert.equal((await as("GET", "/auth/me")).status, 200);
});

test("an organization with no licence row at all is blocked", async () => {
  const org = await seedOrg("unlicensed", { licence: null });
  const as = await signIn(url, org.email);
  const res = await as("GET", `/organizations/${org.orgId}/events`);
  assert.equal(res.status, 403);
  assert.equal(res.body.status, "not_licensed");
});

test("a read-only licence allows reads and refuses writes", async () => {
  const org = await seedOrg("readonly", { licence: "read_only" });
  const as = await signIn(url, org.email);

  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 200);
  assert.equal((await as("GET", `/organizations/${org.orgId}/events/${org.eventId}`)).status, 200);

  for (const [method, route, body] of [
    ["POST", `/organizations/${org.orgId}/events`, newEvent()],
    ["PUT", `/organizations/${org.orgId}/events/${org.eventId}`, { title: "Renamed" }],
    ["DELETE", `/organizations/${org.orgId}/events/${org.eventId}`],
    ["POST", `/organizations/${org.orgId}/events/${org.eventId}/guests`, { email: "g@example.test", name: "G" }],
  ]) {
    const res = await as(method, route, body);
    assert.equal(res.status, 403, `${method} ${route} -> ${res.status}`);
    assert.match(res.body.message, /read-only/i);
  }
  assert.equal((await one("select title from events where id = $1", [org.eventId])).title, "readonly event");
});

test("a licence whose end date has passed lapses to read-only on its own", async () => {
  const org = await seedOrg("lapsed");
  await pool.query(
    "update org_modules set ends_at = now() - interval '1 day' where organization_id = $1 and module = 'events'",
    [org.orgId],
  );
  const as = await signIn(url, org.email);

  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 200);
  const write = await as("POST", `/organizations/${org.orgId}/events`, newEvent());
  assert.equal(write.status, 403);
  assert.equal(write.body.status, "read_only");
});

test("a public event page stays readable but stops taking RSVPs once the licence lapses", async () => {
  const org = await seedOrg("public", { licence: "disabled" });
  const anon = client(url);

  assert.equal((await anon("GET", `/public/events/${org.slug}`)).status, 200);
  const rsvp = await anon("POST", `/public/events/${org.slug}/rsvp`, {
    status: "confirmed", name: "Someone", email: "someone@example.test",
  });
  assert.equal(rsvp.status, 403);
  assert.equal(rsvp.body.error, "RSVPS_CLOSED");
  const [{ count }] = (await pool.query("select count(*)::int from guests where event_id = $1", [org.eventId])).rows;
  assert.equal(count, 0);
});

test("only a platform admin can change a licence, and the change takes effect at once", async () => {
  const org = await seedOrg("licensing");
  const as = await signIn(url, org.email);

  // A customer cannot grant or revoke their own modules.
  assert.equal((await as("PUT", `/admin/organizations/${org.orgId}/modules/events`, { status: "disabled" })).status, 401);
  assert.equal((await client(url)("PUT", `/admin/organizations/${org.orgId}/modules/events`, { status: "disabled" })).status, 401);
  assert.equal((await licenceOf(org.orgId)).status, "active");

  const off = await admin("PUT", `/admin/organizations/${org.orgId}/modules/events`, { status: "disabled" });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.status, "disabled");
  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 403);

  const on = await admin("PUT", `/admin/organizations/${org.orgId}/modules/events`, { status: "active", tier: "pro" });
  assert.equal(on.status, 200);
  assert.equal(on.body.tier, "pro");
  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 200);

  // And the launcher reports the new tier.
  const listed = (await as("GET", `/organizations/${org.orgId}/modules`)).body.modules.find((m) => m.key === "events");
  assert.equal(listed.tier, "pro");
});

test("licensing rejects an unknown module, a bad status and a missing organization", async () => {
  const org = await seedOrg("validation");
  // A name no module will ever have: using a plausible one made this test
  // start passing a licence through the day that module shipped.
  assert.equal((await admin("PUT", `/admin/organizations/${org.orgId}/modules/not-a-module`, { status: "active" })).status, 404);
  assert.equal((await admin("PUT", `/admin/organizations/${org.orgId}/modules/events`, { status: "on" })).status, 400);
  assert.equal((await admin("PUT", `/admin/organizations/99999999/modules/events`, { status: "active" })).status, 404);
});
