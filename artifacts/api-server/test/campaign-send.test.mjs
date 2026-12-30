// Sending a campaign for real: a resolved audience, consent applied, one
// message per person, a postal address in every footer, and a recorded count
// that comes from what was delivered.
//
// Before this, the send route posted a single message to "broadcast@placeholder"
// and reported success, so a campaign marked sent had reached nobody.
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
const SMTP_PORT = 2528;
const closers = [];

const one = async (sql, args) => (await pool.query(sql, args)).rows[0];
const all = async (sql, args) => (await pool.query(sql, args)).rows;

async function startServer(port) {
  const child = spawn(process.execPath, ["dist/index.mjs"], {
    cwd: packageDir,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "production",
      SESSION_SECRET: "test",
      ENCRYPTION_KEY: "44".repeat(32),
      APP_BASE_URL: "https://app.example.test",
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

/** Minimal SMTP server recording who was written to and what was sent. */
function startSmtpSink(port) {
  const mail = { rcpt: [], bodies: [] };
  const server = createServer((socket) => {
    let inData = false;
    let buffer = "";
    let body = "";
    socket.on("error", () => {});
    socket.write("220 sink\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            mail.bodies.push(body);
            body = "";
            socket.write("250 queued\r\n");
          } else {
            body += line + "\n";
          }
          continue;
        }
        if (/^EHLO/i.test(line)) socket.write("250-sink\r\n250 AUTH PLAIN LOGIN\r\n");
        else if (/^AUTH/i.test(line)) socket.write("235 ok\r\n");
        else if (/^RCPT TO/i.test(line)) {
          mail.rcpt.push((line.match(/<([^>]*)>/) ?? [])[1] ?? line);
          socket.write("250 ok\r\n");
        } else if (/^DATA/i.test(line)) { inData = true; socket.write("354 go ahead\r\n"); }
        else if (/^QUIT/i.test(line)) { socket.write("221 bye\r\n"); socket.end(); }
        else socket.write("250 ok\r\n");
      }
    });
  });
  closers.push(() => server.close());
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(mail)));
}

let nextIp = 1;
function client(url) {
  let cookie = "";
  const ip = `192.0.2.${nextIp++}`;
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

async function seedOrg(label, { licence = "active" } = {}) {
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
  return { email, userId: user.id, orgId: org.id, orgName: `${label} Co` };
}

async function makeEvent(orgId, title) {
  return one(
    `insert into events (organization_id, title, slug, status, start_date, end_date)
     values ($1, $2, $3, 'published', now() + interval '10 days', now() + interval '11 days') returning id, slug`,
    [orgId, title, `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 8)}`],
  );
}

async function signIn(url, email) {
  const c = client(url);
  const res = await c("POST", "/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return c;
}


let url, mail;

before(async () => {
  mail = await startSmtpSink(SMTP_PORT);
  url = await startServer(8798);
});

after(async () => {
  for (const close of closers) close();
  await pool.end();
});

/** Points an org's email at the local sink, so a send can be observed. */
async function useLocalSmtp(as, orgId) {
  const res = await as("POST", `/organizations/${orgId}/email-provider`, {
    provider: "custom", host: "127.0.0.1", port: SMTP_PORT,
    user: "mailer@example.test", pass: "sink-pass",
    fromEmail: "mailer@example.test", fromName: "Mailer",
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
}


async function withAddress(orgId) {
  await pool.query("update organizations set postal_address = $2 where id = $1", [
    orgId, "12 Example Street, Nashville TN 37203",
  ]);
}

/** Consent lives in its own table, one row per contact and channel. */
async function unsubscribe(orgId, email) {
  const contact = await one(
    "select id from contacts where organization_id = $1 and email = $2",
    [orgId, email],
  );
  assert.ok(contact, `no contact for ${email}`);
  await pool.query(
    `insert into consents (organization_id, contact_id, channel, status, source, unsubscribed_at)
     values ($1, $2, 'email', 'unsubscribed', 'unsubscribe_link', now())
     on conflict (contact_id, channel) do update
       set status = 'unsubscribed', unsubscribed_at = now()`,
    [orgId, contact.id],
  );
}

async function makeCampaign(orgId, { eventId = null, subject = "Save the date" } = {}) {
  return one(
    `insert into campaigns (organization_id, event_id, name, subject, type, status, html_content, recipient_count)
     values ($1, $2, 'Spring push', $3, 'custom', 'draft', '<p>Hello {{guest.name}}</p>', 0) returning id`,
    [orgId, eventId, subject],
  );
}

async function addGuest(as, orgId, eventId, person) {
  const res = await as("POST", `/organizations/${orgId}/events/${eventId}/guests`, person);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

const sinceLast = (from) => mail.rcpt.slice(from);

test("a campaign for an event reaches every guest, one message each", async () => {
  const org = await seedOrg("reaches");
  const event = await makeEvent(org.orgId, "Spring open day");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);
  await withAddress(org.orgId);

  await addGuest(as, org.orgId, event.id, { email: "first@example.test", name: "First Guest" });
  await addGuest(as, org.orgId, event.id, { email: "second@example.test", name: "Second Guest" });

  const campaign = await makeCampaign(org.orgId, { eventId: event.id });
  const mark = mail.rcpt.length;

  const sent = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.delivered, 2);
  assert.equal(sent.body.failed, 0);

  const got = sinceLast(mark).sort();
  assert.deepEqual(got, ["first@example.test", "second@example.test"]);
  assert.ok(!got.includes("broadcast@placeholder"), "no placeholder address is ever written to");

  const row = await one("select status, recipient_count from campaigns where id = $1", [campaign.id]);
  assert.equal(row.status, "sent");
  assert.equal(row.recipient_count, 2, "the recorded count is what was delivered");
});

test("a campaign with no event goes to the shared contact book", async () => {
  const org = await seedOrg("contactbook");
  const event = await makeEvent(org.orgId, "Seeding event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);
  await withAddress(org.orgId);

  // Guests create shared contacts, which is where a campaign with no event goes.
  await addGuest(as, org.orgId, event.id, { email: "booked@example.test", name: "Booked Person" });

  const campaign = await makeCampaign(org.orgId);
  const mark = mail.rcpt.length;

  const sent = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.delivered, 1);
  assert.deepEqual(sinceLast(mark), ["booked@example.test"]);
});

test("each message is personalised and carries that person's own unsubscribe link", async () => {
  const org = await seedOrg("personal");
  const event = await makeEvent(org.orgId, "Personal event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);
  await withAddress(org.orgId);

  await addGuest(as, org.orgId, event.id, { email: "alice@example.test", name: "Alice" });
  await addGuest(as, org.orgId, event.id, { email: "bob@example.test", name: "Bob" });

  const campaign = await makeCampaign(org.orgId, { eventId: event.id });
  const mark = mail.bodies.length;
  const sent = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));

  const bodies = mail.bodies.slice(mark);
  assert.equal(bodies.length, 2);
  assert.ok(bodies.some((b) => b.includes("Hello Alice")), "Alice's copy greets Alice");
  assert.ok(bodies.some((b) => b.includes("Hello Bob")), "Bob's copy greets Bob");

  const tokens = await all(
    "select unsubscribe_token from contacts where organization_id = $1 order by email",
    [org.orgId],
  );
  assert.equal(tokens.length, 2);
  for (const { unsubscribe_token: token } of tokens) {
    assert.ok(
      bodies.some((b) => b.replace(/=\r?\n/g, "").replace(/\s+/g, "").includes(token)),
      "every person gets their own unsubscribe token, not a shared one",
    );
  }
});

test("an unsubscribed person is suppressed, not mailed and not counted as a failure", async () => {
  const org = await seedOrg("suppress");
  const event = await makeEvent(org.orgId, "Consent event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);
  await withAddress(org.orgId);

  await addGuest(as, org.orgId, event.id, { email: "stays@example.test", name: "Stays" });
  await addGuest(as, org.orgId, event.id, { email: "gone@example.test", name: "Gone" });
  await unsubscribe(org.orgId, "gone@example.test");

  const campaign = await makeCampaign(org.orgId, { eventId: event.id });
  const mark = mail.rcpt.length;

  const sent = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.delivered, 1);
  assert.equal(sent.body.suppressed, 1);
  assert.equal(sent.body.failed, 0, "an unsubscribe is a choice, not a delivery failure");
  assert.deepEqual(sinceLast(mark), ["stays@example.test"]);

  const row = await one("select recipient_count from campaigns where id = $1", [campaign.id]);
  assert.equal(row.recipient_count, 1);
});

test("every message carries the organisation's postal address", async () => {
  const org = await seedOrg("canspam");
  const event = await makeEvent(org.orgId, "Address event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);
  await withAddress(org.orgId);

  await addGuest(as, org.orgId, event.id, { email: "reader@example.test", name: "Reader" });
  const campaign = await makeCampaign(org.orgId, { eventId: event.id });
  const mark = mail.bodies.length;

  const sent = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));

  const body = mail.bodies.slice(mark).join("\n").replace(/=\r?\n/g, "");
  assert.ok(body.includes("12 Example Street"), "CAN-SPAM requires the sender's physical address");
});

test("a send is refused outright when no postal address is set", async () => {
  const org = await seedOrg("noaddress");
  const event = await makeEvent(org.orgId, "No address event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);

  await addGuest(as, org.orgId, event.id, { email: "nobody@example.test", name: "Nobody" });
  const campaign = await makeCampaign(org.orgId, { eventId: event.id });
  const mark = mail.rcpt.length;

  const sent = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(sent.status, 400, JSON.stringify(sent.body));
  assert.equal(sent.body.error, "POSTAL_ADDRESS_REQUIRED");
  assert.deepEqual(sinceLast(mark), [], "nothing is sent that would break the law on the org's behalf");

  const row = await one("select status, sent_at from campaigns where id = $1", [campaign.id]);
  assert.equal(row.status, "draft", "a refused send leaves the campaign a draft");
  assert.equal(row.sent_at, null);
});

test("the postal address can be saved through the organisation settings", async () => {
  const org = await seedOrg("settings");
  const as = await signIn(url, org.email);

  const saved = await as("PUT", `/organizations/${org.orgId}`, {
    postalAddress: "9 Settings Road, Nashville TN 37203",
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.postalAddress, "9 Settings Road, Nashville TN 37203");
});

test("sending the same campaign twice is refused", async () => {
  const org = await seedOrg("twice");
  const event = await makeEvent(org.orgId, "Twice event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);
  await withAddress(org.orgId);

  await addGuest(as, org.orgId, event.id, { email: "once@example.test", name: "Once" });
  const campaign = await makeCampaign(org.orgId, { eventId: event.id });

  const first = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(first.status, 200, JSON.stringify(first.body));

  const mark = mail.rcpt.length;
  const second = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(second.body.error, "ALREADY_SENT");
  assert.deepEqual(sinceLast(mark), [], "a double click does not mail everyone twice");

  const row = await one("select recipient_count from campaigns where id = $1", [campaign.id]);
  assert.equal(row.recipient_count, 1, "the first send's count survives the second attempt");
});

test("a campaign with nobody to send to is refused, not marked sent", async () => {
  const org = await seedOrg("empty");
  const event = await makeEvent(org.orgId, "Empty event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);
  await withAddress(org.orgId);

  const campaign = await makeCampaign(org.orgId, { eventId: event.id });
  const sent = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(sent.status, 400, JSON.stringify(sent.body));
  assert.equal(sent.body.error, "NO_RECIPIENTS");

  const row = await one("select status from campaigns where id = $1", [campaign.id]);
  assert.equal(row.status, "draft");
});

test("the activity record says what was delivered, not what was hoped for", async () => {
  const org = await seedOrg("activity");
  const event = await makeEvent(org.orgId, "Activity event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);
  await withAddress(org.orgId);

  await addGuest(as, org.orgId, event.id, { email: "counted@example.test", name: "Counted" });
  await addGuest(as, org.orgId, event.id, { email: "quiet@example.test", name: "Quiet" });
  await unsubscribe(org.orgId, "quiet@example.test");

  const campaign = await makeCampaign(org.orgId, { eventId: event.id });
  const sent = await as("POST", `/organizations/${org.orgId}/campaigns/${campaign.id}/send`);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));

  const activity = await one(
    "select type, description from activity where organization_id = $1 and entity_type = 'campaign' order by id desc limit 1",
    [org.orgId],
  );
  assert.equal(activity.type, "campaign_sent");
  assert.match(activity.description, /1 delivered/);
  assert.match(activity.description, /1 unsubscribed/);
});

test('saving a campaign with an empty schedule clears it instead of failing', async () => {
  const org = await seedOrg("schedule");
  const event = await makeEvent(org.orgId, "Schedule event");
  const as = await signIn(url, org.email);
  const campaign = await makeCampaign(org.orgId, { eventId: event.id });

  // The editor sends "" for "no date". Left as a string it reaches the driver
  // and fails with "value.toISOString is not a function".
  const cleared = await as("PATCH", `/organizations/${org.orgId}/campaigns/${campaign.id}`, {
    name: "Spring push", subject: "Save the date", scheduledAt: "",
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.scheduledAt, null);

  const set = await as("PATCH", `/organizations/${org.orgId}/campaigns/${campaign.id}`, {
    name: "Spring push", subject: "Save the date", scheduledAt: "2027-03-01T10:00:00.000Z",
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.scheduledAt, "2027-03-01T10:00:00.000Z");

  const bad = await as("PATCH", `/organizations/${org.orgId}/campaigns/${campaign.id}`, {
    name: "Spring push", subject: "Save the date", scheduledAt: "not-a-date",
  });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
});
