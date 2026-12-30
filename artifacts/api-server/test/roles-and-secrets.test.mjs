// Role enforcement, suspension, the invite flow, and credential storage.
// Runs the built server in production mode against a real Postgres.
// Requires DATABASE_URL (schema already pushed) and a built api-server bundle.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import path from "node:path";
import bcrypt from "bcryptjs";
import pg from "pg";

const packageDir = path.resolve(import.meta.dirname, "..");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const PASSWORD = "correct-horse";
const ENCRYPTION_KEY = "22".repeat(32);
const SMTP_PORT = 2526;
const REDACTED = "__stored__";
const closers = [];

const one = async (sql, args) => (await pool.query(sql, args)).rows[0];

async function startServer(port) {
  const child = spawn(process.execPath, ["dist/index.mjs"], {
    cwd: packageDir,
    env: { ...process.env, PORT: String(port), NODE_ENV: "production", SESSION_SECRET: "test", ENCRYPTION_KEY },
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

/** Minimal SMTP server, so a real send proves the stored password decrypts. */
function startSmtpSink(port) {
  const received = [];
  const server = createServer((socket) => {
    let inData = false;
    let buffer = "";
    socket.on("error", () => {});
    socket.write("220 sink\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (inData) {
          if (line === ".") { inData = false; socket.write("250 queued\r\n"); }
          continue;
        }
        if (/^EHLO/i.test(line)) socket.write("250-sink\r\n250 AUTH PLAIN LOGIN\r\n");
        else if (/^AUTH/i.test(line)) { received.push(line); socket.write("235 ok\r\n"); }
        else if (/^RCPT/i.test(line)) { received.push(line); socket.write("250 ok\r\n"); }
        else if (/^DATA/i.test(line)) { inData = true; socket.write("354 go ahead\r\n"); }
        else if (/^QUIT/i.test(line)) { socket.write("221 bye\r\n"); socket.end(); }
        else socket.write("250 ok\r\n");
      }
    });
  });
  closers.push(() => server.close());
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(received)));
}

let nextIp = 1;
function client(url) {
  let cookie = "";
  const ip = `198.51.100.${nextIp++}`;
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

async function makeUser(label) {
  const email = `${label}-${randomUUID().slice(0, 8)}@example.test`;
  const user = await one(
    "insert into users (email, name, password_hash, email_verified) values ($1, $2, $3, true) returning id",
    [email, label, await bcrypt.hash(PASSWORD, 4)],
  );
  return { email, id: user.id };
}

async function addMember(orgId, userId, role, status = "active") {
  return one(
    "insert into team_members (user_id, organization_id, role, status) values ($1, $2, $3, $4) returning id",
    [userId, orgId, role, status],
  );
}

async function signIn(url, email) {
  const c = client(url);
  const res = await c("POST", "/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return c;
}

let url, smtpMail, orgId, eventId, owner, admin, manager, member, suspended;
let asOwner, asAdmin, asManager, asMember, asSuspended;

before(async () => {
  smtpMail = await startSmtpSink(SMTP_PORT);
  url = await startServer(8793);

  owner = await makeUser("owner");
  // The agency plan keeps plan limits out of these role tests.
  const org = await one(
    "insert into organizations (name, slug, owner_id, plan) values ('Roles Co', $1, $2, 'agency') returning id",
    [`roles-${randomUUID()}`, owner.id],
  );
  orgId = org.id;
  owner.memberId = (await addMember(orgId, owner.id, "owner")).id;
  await pool.query("insert into org_modules (organization_id, module) values ($1, 'events')", [orgId]);

  for (const [label, role] of [["admin", "admin"], ["manager", "manager"], ["member", "member"]]) {
    const user = await makeUser(label);
    user.memberId = (await addMember(orgId, user.id, role)).id;
    if (role === "admin") admin = user;
    if (role === "manager") manager = user;
    if (role === "member") member = user;
  }
  suspended = await makeUser("suspended");
  suspended.memberId = (await addMember(orgId, suspended.id, "manager", "suspended")).id;

  const event = await one(
    `insert into events (organization_id, title, start_date, end_date)
     values ($1, 'Roles event', now() + interval '10 days', now() + interval '11 days') returning id`,
    [orgId],
  );
  eventId = event.id;

  [asOwner, asAdmin, asManager, asMember, asSuspended] = await Promise.all(
    [owner, admin, manager, member, suspended].map((u) => signIn(url, u.email)),
  );
});

after(async () => {
  for (const close of closers) close();
  await pool.end();
});

const newEvent = () => ({
  title: "New", type: "onsite", category: "conference", timezone: "UTC",
  startDate: new Date(Date.now() + 30 * 864e5).toISOString(),
  endDate: new Date(Date.now() + 31 * 864e5).toISOString(),
});

test("a member can read, but cannot change anything", async () => {
  assert.equal((await asMember("GET", `/organizations/${orgId}/events`)).status, 200);
  assert.equal((await asMember("GET", `/organizations/${orgId}`)).status, 200);
  assert.equal((await asMember("GET", `/organizations/${orgId}/team`)).status, 200);

  for (const [method, route, body] of [
    ["POST", `/organizations/${orgId}/events`, newEvent()],
    ["DELETE", `/organizations/${orgId}/events/${eventId}`],
    ["PUT", `/organizations/${orgId}/events/${eventId}`, { title: "Renamed" }],
    ["POST", `/organizations/${orgId}/events/${eventId}/guests`, { email: "g@example.test", name: "G" }],
    ["POST", `/organizations/${orgId}/campaigns`, { name: "c", subject: "s", type: "custom" }],
    ["PUT", `/organizations/${orgId}`, { name: "Renamed Co" }],
  ]) {
    const res = await asMember(method, route, body);
    assert.equal(res.status, 403, `${method} ${route} -> ${res.status}`);
  }
  assert.equal((await one("select title from events where id = $1", [eventId])).title, "Roles event");
});

test("a member cannot touch the team, the plan or stored credentials", async () => {
  for (const [method, route, body] of [
    ["POST", `/organizations/${orgId}/team`, { email: "x@example.test", name: "X", role: "admin" }],
    ["PUT", `/organizations/${orgId}/team/${member.memberId}`, { role: "admin" }],
    ["PUT", `/organizations/${orgId}/team/${owner.memberId}`, { status: "suspended" }],
    ["DELETE", `/organizations/${orgId}/team/${owner.memberId}`],
    ["PATCH", `/organizations/${orgId}/plan`, { plan: "agency" }],
    ["GET", `/organizations/${orgId}/integrations`],
    ["GET", `/organizations/${orgId}/email-provider`],
    ["POST", `/organizations/${orgId}/email-provider`, { provider: "gmail", user: "a@b.test", pass: "p" }],
    ["GET", `/organizations/${orgId}/sending-domains`],
  ]) {
    const res = await asMember(method, route, body);
    assert.equal(res.status, 403, `${method} ${route} -> ${res.status}`);
  }
  const row = await one("select role, status from team_members where id = $1", [member.memberId]);
  assert.deepEqual(row, { role: "member", status: "active" });
  assert.equal((await one("select status from team_members where id = $1", [owner.memberId])).status, "active");
});

test("a manager runs events but cannot reach the team, plan or credentials", async () => {
  const created = await asManager("POST", `/organizations/${orgId}/events`, newEvent());
  assert.equal(created.status, 201);
  assert.equal((await asManager("DELETE", `/organizations/${orgId}/events/${created.body.id}`)).status, 204);

  for (const [method, route, body] of [
    ["POST", `/organizations/${orgId}/team`, { email: "y@example.test", name: "Y", role: "member" }],
    ["PATCH", `/organizations/${orgId}/plan`, { plan: "agency" }],
    ["GET", `/organizations/${orgId}/integrations`],
    ["PUT", `/organizations/${orgId}`, { name: "Nope" }],
  ]) {
    assert.equal((await asManager(method, route, body)).status, 403, `${method} ${route}`);
  }
});

test("a suspended member is locked out even though the membership row remains", async () => {
  for (const [method, route] of [
    ["GET", `/organizations/${orgId}/events`],
    ["GET", `/organizations/${orgId}`],
    ["POST", `/organizations/${orgId}/events`],
  ]) {
    const res = await asSuspended(method, route, method === "POST" ? newEvent() : undefined);
    assert.equal(res.status, 403, `${method} ${route}`);
    assert.match(JSON.stringify(res.body), /suspended/i);
  }
});

test("an admin cannot demote, suspend or remove an owner", async () => {
  for (const [method, body] of [["PUT", { role: "member" }], ["PUT", { status: "suspended" }], ["DELETE", undefined]]) {
    const res = await asAdmin(method, `/organizations/${orgId}/team/${owner.memberId}`, body);
    assert.equal(res.status, 403, `${method} ${JSON.stringify(body)} -> ${res.status}`);
    assert.match(res.body.message, /owner/i);
  }
  const row = await one("select role, status from team_members where id = $1", [owner.memberId]);
  assert.deepEqual(row, { role: "owner", status: "active" });
});

test("an owner cannot remove themselves while they are the only owner", async () => {
  assert.equal((await asOwner("PUT", `/organizations/${orgId}/team/${owner.memberId}`, { role: "member" })).status, 403);
  assert.equal((await asOwner("DELETE", `/organizations/${orgId}/team/${owner.memberId}`)).status, 403);
  assert.equal((await one("select role from team_members where id = $1", [owner.memberId])).role, "owner");
});

test("an admin can manage members below them", async () => {
  const res = await asAdmin("PUT", `/organizations/${orgId}/team/${member.memberId}`, { role: "manager" });
  assert.equal(res.status, 200);
  assert.equal(res.body.role, "manager");
  await pool.query("update team_members set role = 'member' where id = $1", [member.memberId]);
});

test("an invite works end to end for someone with no account", async () => {
  const email = `New.Person-${randomUUID().slice(0, 8)}@Example.test`;
  const invite = await asAdmin("POST", `/organizations/${orgId}/team`, { email, name: "New Person", role: "member" });
  assert.equal(invite.status, 201);
  const token = invite.body.inviteLink.split("token=")[1];

  // The link is opened from an email, with no session.
  const guest = client(url);
  const info = await guest("GET", `/invite/${token}`);
  assert.equal(info.status, 200);
  assert.equal(info.body.isNewUser, true);
  assert.equal(info.body.orgName, "Roles Co");

  assert.equal((await guest("POST", `/invite/${token}/accept`, { password: PASSWORD })).status, 200);

  // They can log in straight away, with the address as they typed it.
  const invitee = client(url);
  const login = await invitee("POST", "/auth/login", { email, password: PASSWORD });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.equal((await invitee("GET", `/organizations/${orgId}/events`)).status, 200);

  // Stored lowercase, exactly once, and now active.
  const rows = await pool.query("select id from users where lower(email) = lower($1)", [email]);
  assert.equal(rows.rowCount, 1);
  assert.equal((await one("select email from users where id = $1", [rows.rows[0].id])).email, email.toLowerCase());
  const membership = await one("select status from team_members where user_id = $1 and organization_id = $2", [rows.rows[0].id, orgId]);
  assert.equal(membership.status, "active");

  // A second invite to the same person is refused, and the token is spent.
  const again = await asAdmin("POST", `/organizations/${orgId}/team`, { email: email.toLowerCase(), name: "New Person", role: "member" });
  assert.equal(again.status, 409);
  assert.equal((await guest("POST", `/invite/${token}/accept`, { password: "another-password" })).status, 404);
});

test("an SMTP password is encrypted at rest, never returned, and still usable", async () => {
  const secret = `smtp-secret-${randomUUID()}`;
  const save = await asAdmin("POST", `/organizations/${orgId}/email-provider`, {
    provider: "custom", host: "127.0.0.1", port: SMTP_PORT,
    user: "mailer@example.test", pass: secret, fromEmail: "mailer@example.test", fromName: "Mailer",
  });
  assert.equal(save.status, 200);

  const stored = () => one(
    "select metadata from integrations where organization_id = $1 and platform = 'smtp_provider'",
    [orgId],
  );
  const first = await stored();
  assert.match(first.metadata.pass, /^enc:v1:/);
  assert.ok(!JSON.stringify(first.metadata).includes(secret), "plaintext password found in the database");

  const read = await asAdmin("GET", `/organizations/${orgId}/email-provider`);
  assert.equal(read.body.passSet, true);
  assert.ok(!JSON.stringify(read.body).includes(secret), "password returned to the client");

  // The stored password decrypts: a real send reaches the SMTP server.
  const sent = await asAdmin("POST", `/organizations/${orgId}/email-provider/test`, { to: "someone@example.test" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.ok(smtpMail.some((l) => l.includes("someone@example.test")), `SMTP sink saw: ${JSON.stringify(smtpMail)}`);

  // Saving again without re-entering the password keeps it.
  await asAdmin("POST", `/organizations/${orgId}/email-provider`, {
    provider: "custom", host: "127.0.0.1", port: SMTP_PORT, user: "mailer@example.test", fromName: "Renamed",
  });
  const second = await stored();
  assert.equal(second.metadata.pass, first.metadata.pass);
  assert.equal(second.metadata.fromName, "Renamed");
});

test("integration credentials are encrypted, redacted on read, and kept on re-save", async () => {
  const secret = `ghl-token-${randomUUID()}`;
  const created = await asAdmin("POST", `/organizations/${orgId}/integrations`, {
    platform: "gohighlevel", platformType: "crm", accountName: "GHL",
    metadata: { apiKey: secret, locationId: "loc-1" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.metadata.apiKey, REDACTED);
  assert.equal(created.body.metadata.apiKeySet, true);

  const stored = () => one(
    "select metadata from integrations where organization_id = $1 and platform = 'gohighlevel'",
    [orgId],
  );
  const first = await stored();
  assert.match(first.metadata.apiKey, /^enc:v1:/);
  assert.equal(first.metadata.locationId, "loc-1");

  const list = await asAdmin("GET", `/organizations/${orgId}/integrations`);
  const ghl = list.body.find((i) => i.platform === "gohighlevel");
  assert.equal(ghl.metadata.apiKey, REDACTED);
  assert.ok(!JSON.stringify(list.body).includes(secret), "credential returned to the client");

  // The UI reads, edits and posts the whole object back; the redacted
  // placeholder must not overwrite the real credential.
  await asAdmin("POST", `/organizations/${orgId}/integrations`, {
    platform: "gohighlevel", platformType: "crm", accountName: "GHL",
    metadata: { apiKey: REDACTED, apiKeySet: true, locationId: "loc-2" },
  });
  const second = await stored();
  assert.equal(second.metadata.apiKey, first.metadata.apiKey);
  assert.equal(second.metadata.locationId, "loc-2");
  assert.ok(!("apiKeySet" in second.metadata), "the UI's display flag was stored");
});

test("the AI provider key is write-only and survives unrelated saves", async () => {
  const secret = `sk-ai-${randomUUID()}`;
  assert.equal((await asAdmin("PUT", `/organizations/${orgId}`, { name: "Roles Co", aiProvider: "openai", aiApiKey: secret })).status, 200);

  const storedKey = async () => (await one("select ai_api_key from organizations where id = $1", [orgId])).ai_api_key;
  assert.match(await storedKey(), /^enc:v1:/);

  const read = await asAdmin("GET", `/organizations/${orgId}`);
  assert.equal(read.body.aiApiKey, null);
  assert.equal(read.body.aiKeySet, true);
  assert.ok(!JSON.stringify(read.body).includes(secret), "AI key returned to the client");

  const before = await storedKey();
  await asAdmin("PUT", `/organizations/${orgId}`, { name: "Roles Co", aiProvider: "openai", aiModel: "gpt-4o" });
  assert.equal(await storedKey(), before, "saving other settings wiped the key");
  assert.equal((await one("select ai_model from organizations where id = $1", [orgId])).ai_model, "gpt-4o");
});
