// Runs the built server in production mode, started from the same directory as
// `start:prod`, against a real Postgres. Requires DATABASE_URL (schema already
// pushed) plus built api-server and hypespace bundles.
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
const ADMIN = { email: "ops@example.test", password: "test-admin-password" };
const servers = [];
const ENCRYPTION_KEY = "11".repeat(32);

const one = async (sql, args) => (await pool.query(sql, args)).rows[0];

async function startServer(port, env = {}) {
  const base = { ...process.env };
  delete base.ADMIN_EMAIL;
  delete base.ADMIN_PASSWORD;
  const child = spawn(process.execPath, ["dist/index.mjs"], {
    cwd: packageDir,
    env: {
      ...base,
      PORT: String(port),
      NODE_ENV: "production",
      SESSION_SECRET: "test",
      ENCRYPTION_KEY: ENCRYPTION_KEY,
      ...env,
    },
  });
  servers.push(child);
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    const res = await fetch(`${url}/api/healthz`).catch(() => null);
    if (res?.ok) return url;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server did not start:\n${output.slice(0, 2000)}`);
}

let nextIp = 1;
/** Browser behind an HTTPS-terminating proxy; keeps its session cookie. */
function client(url) {
  let cookie = "";
  const ip = `203.0.113.${nextIp++}`;
  return async (method, route, body) => {
    const res = await fetch(`${url}/api${route}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-forwarded-proto": "https",
        "x-forwarded-for": ip,
        cookie,
      },
      body: body && JSON.stringify(body),
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json, setCookie };
  };
}

/** A customer: verified user, their org, one event with a guest, campaign, reminder and post. */
async function seedCustomer(label) {
  const id = randomUUID().slice(0, 8);
  const email = `${label}-${id}@example.test`;
  const user = await one(
    "insert into users (email, name, password_hash, email_verified) values ($1, $2, $3, true) returning id",
    [email, label, await bcrypt.hash(PASSWORD, 4)],
  );
  const org = await one(
    "insert into organizations (name, slug, owner_id, ai_api_key) values ($1, $2, $3, $4) returning id",
    [label, `${label}-${id}`, user.id, `key-of-${label}`],
  );
  await pool.query("insert into team_members (user_id, organization_id, role) values ($1, $2, 'owner')", [user.id, org.id]);
  await pool.query("insert into org_modules (organization_id, module) values ($1, 'events')", [org.id]);
  const event = await one(
    `insert into events (organization_id, title, start_date, end_date)
     values ($1, $2, now() + interval '20 days', now() + interval '21 days') returning id`,
    [org.id, `${label} event`],
  );
  await pool.query("insert into guests (event_id, email, name, status) values ($1, 'guest@example.test', 'Guest', 'confirmed')", [event.id]);
  await pool.query("insert into campaigns (organization_id, event_id, name, subject) values ($1, $2, 'c', 'c')", [org.id, event.id]);
  await pool.query("insert into social_posts (organization_id, event_id, platform, content) values ($1, $2, 'linkedin', 'p')", [org.id, event.id]);
  const reminder = await one("insert into reminders (event_id, subject, message) values ($1, 'private', 'private') returning id", [event.id]);
  return { email, userId: user.id, orgId: org.id, eventId: event.id, reminderId: reminder.id };
}

const childRows = async (eventId) =>
  Number((await one(
    `select (select count(*) from guests where event_id = $1) + (select count(*) from campaigns where event_id = $1)
          + (select count(*) from reminders where event_id = $1) + (select count(*) from social_posts where event_id = $1) as n`,
    [eventId],
  )).n);

let url, alice, bob, asAlice, asBob, aliceLogin;

before(async () => {
  // user 1 is a real customer: code that hardcodes "user 1" leaks this org
  await pool.query("insert into users (id, email, name, password_hash) values (1, 'first@example.test', 'First', 'x') on conflict do nothing");
  await pool.query("select setval('users_id_seq', (select max(id) from users))");
  const first = await one("insert into organizations (name, slug, owner_id, ai_api_key) values ('First', $1, 1, 'key-of-first') returning id", [`first-${randomUUID()}`]);
  await pool.query("insert into org_modules (organization_id, module) values ($1, 'events')", [first.id]);
  await pool.query("insert into team_members (user_id, organization_id, role) values (1, $1, 'owner')", [first.id]);

  alice = await seedCustomer("alice");
  bob = await seedCustomer("bob");
  url = await startServer(8791, { ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password });
  asAlice = client(url);
  asBob = client(url);
  aliceLogin = await asAlice("POST", "/auth/login", { email: alice.email, password: PASSWORD });
  await asBob("POST", "/auth/login", { email: bob.email, password: PASSWORD });
});

after(async () => {
  for (const s of servers) s.kill();
  await pool.end();
});

test("production server serves the web app, including deep links", async () => {
  for (const route of ["/", "/login", "/events/1"]) {
    const res = await fetch(url + route);
    assert.equal(res.status, 200, route);
    assert.match(await res.text(), /<div id="root">/, route);
  }
});

test("login behind an HTTPS proxy sets a secure cookie and the session persists", async () => {
  assert.equal(aliceLogin.status, 200);
  assert.match(aliceLogin.setCookie ?? "", /Secure/);
  assert.equal((await asAlice("GET", "/auth/me")).status, 200);
});

test("normal page loads are not rate limited, but password guessing is, per client", async () => {
  for (let i = 0; i < 30; i++) assert.equal((await asAlice("GET", "/auth/me")).status, 200);
  const attacker = client(url);
  let last;
  for (let i = 0; i < 21; i++) last = await attacker("POST", "/auth/login", { email: alice.email, password: "wrong" });
  assert.equal(last.status, 429);
  assert.equal((await client(url)("POST", "/auth/login", { email: alice.email, password: PASSWORD })).status, 200);
});

test("reminders of another org's event cannot be read, created, sent or deleted", async () => {
  const base = `/organizations/${bob.orgId}/events/${alice.eventId}/reminders`;
  const before = await childRows(alice.eventId);
  assert.equal((await asBob("GET", base)).status, 404);
  assert.equal((await asBob("POST", base, { type: "before_event", offsetHours: 1, subject: "x", message: "x" })).status, 404);
  assert.equal((await asBob("POST", `${base}/${alice.reminderId}/send`)).status, 404);
  assert.equal((await asBob("DELETE", `${base}/${alice.reminderId}`)).status, 404);
  assert.equal(await childRows(alice.eventId), before);
  assert.equal((await one("select status from reminders where id = $1", [alice.reminderId])).status, "pending");
});

test("another org's event cannot be deleted, including via lenient id parsing", async () => {
  for (const id of [alice.eventId, `${alice.eventId}abc`, `%20${alice.eventId}`]) {
    assert.equal((await asBob("DELETE", `/organizations/${bob.orgId}/events/${id}`)).status, 404, String(id));
  }
  assert.equal(await childRows(alice.eventId), 4);
});

test("an owner can still manage their own event and reminders", async () => {
  const base = `/organizations/${bob.orgId}/events/${bob.eventId}`;
  assert.equal((await asBob("GET", `${base}/reminders`)).body.length, 1);
  assert.equal((await asBob("DELETE", base)).status, 204);
  assert.equal(await childRows(bob.eventId), 0);
  // non-numeric sibling route is not swallowed by the event guard
  assert.equal((await asBob("POST", `/organizations/${bob.orgId}/events/ai-describe`, { title: "t" })).body.error, "AI_NOT_CONFIGURED");
});

test("organization list and creation use the signed-in user", async () => {
  const list = await asAlice("GET", "/organizations");
  assert.deepEqual(list.body.map((o) => o.id), [alice.orgId]);
  const slug = `second-${randomUUID()}`;
  const created = await asAlice("POST", "/organizations", { name: "Second", slug });
  assert.equal(created.status, 201);
  assert.equal(created.body.ownerId, alice.userId);
  assert.equal((await asAlice("GET", "/organizations")).body.length, 2);
});

test("AI generation rejects another org's event", async () => {
  await pool.query("update organizations set ai_provider = 'openai' where id = $1", [bob.orgId]);
  const body = { eventId: alice.eventId, campaignType: "invitation", tone: "friendly" };
  for (const route of ["ai-generate", "ai-generate-image"]) {
    const res = await asBob("POST", `/organizations/${bob.orgId}/campaigns/${route}`, body);
    assert.equal(res.status, 404, route);
  }
});

test("admin login: configured credentials work and guessing is rate limited", async () => {
  assert.equal((await client(url)("POST", "/admin/login", ADMIN)).status, 200);
  const attacker = client(url);
  let last;
  for (let i = 0; i < 21; i++) last = await attacker("POST", "/admin/login", { email: ADMIN.email, password: "wrong" });
  assert.equal(last.status, 429);
});

test("admin login is disabled when no credentials are configured", async () => {
  const noAdmin = await startServer(8792);
  for (const body of [{ email: "admin@hypespace.app", password: "HypeAdmin2026!" }, {}]) {
    assert.equal((await client(noAdmin)("POST", "/admin/login", body)).status, 401);
  }
});
