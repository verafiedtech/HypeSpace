// Shared contacts, companies and consent: one person has one record, one
// history and one subscription state across every event and module.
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
const SMTP_PORT = 2527;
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

const contactsOf = (orgId) =>
  all("select id, email, name, phone, specialty, company_id from contacts where organization_id = $1 order by email", [orgId]);

let url, mail;
/** Guests written straight to the database before the server booted. */
let legacy;

before(async () => {
  mail = await startSmtpSink(SMTP_PORT);

  // A guest row with no contact, created before startup, for the backfill test.
  legacy = await seedOrg("legacy");
  const legacyEvent = await makeEvent(legacy.orgId, "Legacy event");
  legacy.guest = await one(
    `insert into guests (event_id, email, name, practice_name, status)
     values ($1, 'old.timer@example.test', 'Old Timer', 'Old Practice', 'confirmed') returning id`,
    [legacyEvent.id],
  );

  url = await startServer(8795);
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

test("adding a guest creates one shared contact, with their practice as a company", async () => {
  const org = await seedOrg("adding");
  const event = await makeEvent(org.orgId, "First event");
  const as = await signIn(url, org.email);

  const added = await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests`, {
    email: "Dr.Jane@Example.test", name: "Dr Jane", phone: "0123", company: "Smith Dental.",
  });
  assert.equal(added.status, 201, JSON.stringify(added.body));

  const contacts = await contactsOf(org.orgId);
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].email, "dr.jane@example.test", "the address is the identity, so it is stored lower-cased");
  assert.equal(contacts[0].phone, "0123");

  const company = await one("select name, normalized_name from companies where id = $1", [contacts[0].company_id]);
  assert.equal(company.name, "Smith Dental.");
  assert.equal(company.normalized_name, "smith dental");

  const guest = await one("select contact_id from guests where event_id = $1", [event.id]);
  assert.equal(guest.contact_id, contacts[0].id, "the guest row points at the shared contact");
});

test("the same person at two events is one contact with one history", async () => {
  const org = await seedOrg("history");
  const march = await makeEvent(org.orgId, "March study club");
  const june = await makeEvent(org.orgId, "June study club");
  const as = await signIn(url, org.email);

  // Added by hand to one event, and arriving by public RSVP at the other —
  // the two paths must land on the same person.
  assert.equal((await as("POST", `/organizations/${org.orgId}/events/${march.id}/guests`, {
    email: "repeat@example.test", name: "Repeat Visitor", company: "Repeat Practice",
  })).status, 201);
  assert.equal((await client(url)("POST", `/public/events/${june.slug}/rsvp`, {
    status: "confirmed", email: "Repeat@Example.test", name: "Repeat Visitor",
    practiceName: "Repeat Practice.", specialty: "Periodontics", optInFuture: true,
  })).status, 201);

  const contacts = await contactsOf(org.orgId);
  assert.equal(contacts.length, 1, `expected one contact, got ${JSON.stringify(contacts)}`);

  const detail = await as("GET", `/organizations/${org.orgId}/contacts/${contacts[0].id}`);
  assert.equal(detail.status, 200);
  // The RSVP form knows more about them than the hand-added row did, and that
  // detail is filled in rather than kept on a second record.
  assert.equal(detail.body.specialty, "Periodontics");
  assert.equal(detail.body.stats.events, 2);
  assert.deepEqual(
    detail.body.history.map((h) => h.eventTitle).sort(),
    ["June study club", "March study club"],
  );
  assert.equal(detail.body.history.find((h) => h.eventTitle === "June study club").rsvp, "confirmed");

  // The ticked "keep me posted" box is recorded against the person.
  assert.equal(detail.body.emailConsent, "subscribed");
  assert.equal(detail.body.consents.find((c) => c.channel === "email").source, "rsvp_opt_in");

  // And one company, not two.
  assert.equal((await all("select id from companies where organization_id = $1", [org.orgId])).length, 1);
});

test("a bulk import links every guest to a contact", async () => {
  const org = await seedOrg("bulk");
  const event = await makeEvent(org.orgId, "Bulk event");
  const as = await signIn(url, org.email);

  const res = await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests/bulk`, {
    guests: [
      { email: "one@example.test", name: "One", company: "Practice A" },
      { email: "two@example.test", name: "Two", company: "Practice A" },
      { email: "three@example.test", name: "Three", company: "Practice B" },
    ],
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));

  assert.equal((await contactsOf(org.orgId)).length, 3);
  assert.equal((await all("select id from companies where organization_id = $1", [org.orgId])).length, 2);
  const unlinked = await all("select id from guests where event_id = $1 and contact_id is null", [event.id]);
  assert.equal(unlinked.length, 0);
});

test("the contact list is searchable and scoped to the organization", async () => {
  const mine = await seedOrg("mine");
  const theirs = await seedOrg("theirs");
  const myEvent = await makeEvent(mine.orgId, "My event");
  const theirEvent = await makeEvent(theirs.orgId, "Their event");
  const asMine = await signIn(url, mine.email);
  const asTheirs = await signIn(url, theirs.email);

  await asMine("POST", `/organizations/${mine.orgId}/events/${myEvent.id}/guests`, { email: "findme@example.test", name: "Find Me" });
  await asTheirs("POST", `/organizations/${theirs.orgId}/events/${theirEvent.id}/guests`, { email: "hidden@example.test", name: "Hidden Person" });

  const list = await asMine("GET", `/organizations/${mine.orgId}/contacts`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.contacts.map((c) => c.email), ["findme@example.test"]);

  const search = await asMine("GET", `/organizations/${mine.orgId}/contacts?search=Find`);
  assert.equal(search.body.contacts.length, 1);
  assert.equal((await asMine("GET", `/organizations/${mine.orgId}/contacts?search=Hidden`)).body.contacts.length, 0);

  // Another organization's contact cannot be read or changed through this org.
  const theirContact = (await contactsOf(theirs.orgId))[0];
  assert.equal((await asMine("GET", `/organizations/${mine.orgId}/contacts/${theirContact.id}`)).status, 404);
  assert.equal((await asMine("PUT", `/organizations/${mine.orgId}/contacts/${theirContact.id}`, { name: "Hacked" })).status, 404);
  assert.equal((await one("select name from contacts where id = $1", [theirContact.id])).name, "Hidden Person");
});

test("a contact can be edited, and the practice is created on the way", async () => {
  const org = await seedOrg("editing");
  const event = await makeEvent(org.orgId, "Editing event");
  const as = await signIn(url, org.email);
  await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests`, { email: "edit@example.test", name: "Edit Me" });
  const contact = (await contactsOf(org.orgId))[0];

  const res = await as("PUT", `/organizations/${org.orgId}/contacts/${contact.id}`, {
    name: "Edited Name", phone: "555", title: "Practice Manager", company: "New Practice",
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.name, "Edited Name");
  assert.equal(res.body.companyName, "New Practice");
  assert.ok(await one("select id from companies where organization_id = $1 and name = 'New Practice'", [org.orgId]));
});

test("an unsubscribe link works without signing in, and can be reversed", async () => {
  const org = await seedOrg("unsub");
  const event = await makeEvent(org.orgId, "Unsub event");
  const as = await signIn(url, org.email);
  await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests`, { email: "leaver@example.test", name: "Leaver" });

  const contact = (await contactsOf(org.orgId))[0];
  const { unsubscribe_token: token } = await one("select unsubscribe_token from contacts where id = $1", [contact.id]);
  const anon = client(url);

  const page = await anon("GET", `/public/unsubscribe/${token}`);
  assert.equal(page.status, 200);
  assert.equal(page.body.email, "leaver@example.test");
  assert.equal(page.body.organization, org.orgName);

  const off = await anon("POST", `/public/unsubscribe/${token}`, {});
  assert.equal(off.status, 200);
  assert.equal(off.body.status, "unsubscribed");
  assert.equal((await one("select status, source from consents where contact_id = $1", [contact.id])).source, "unsubscribe_link");

  const back = await anon("POST", `/public/unsubscribe/${token}`, { resubscribe: true });
  assert.equal(back.body.status, "subscribed");
  assert.equal((await one("select status from consents where contact_id = $1", [contact.id])).status, "subscribed");

  assert.equal((await anon("GET", "/public/unsubscribe/not-a-real-token")).status, 404);
});

test("unsubscribing stops reminders, and the mail carries an unsubscribe link", async () => {
  const org = await seedOrg("reminding");
  const event = await makeEvent(org.orgId, "Reminding event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);

  await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests/bulk`, {
    guests: [
      { email: "stays@example.test", name: "Stays" },
      { email: "goes@example.test", name: "Goes" },
    ],
  });
  await pool.query("update guests set status = 'confirmed' where event_id = $1", [event.id]);

  // One of them unsubscribes, through the link in an earlier email.
  const goes = await one("select id, unsubscribe_token from contacts where organization_id = $1 and email = 'goes@example.test'", [org.orgId]);
  assert.equal((await client(url)("POST", `/public/unsubscribe/${goes.unsubscribe_token}`, {})).status, 200);

  const reminder = await as("POST", `/organizations/${org.orgId}/events/${event.id}/reminders`, {
    type: "before_event", subject: "See you soon", message: "The event is close.", offsetHours: 24, audience: "confirmed",
  });
  assert.equal(reminder.status, 201, JSON.stringify(reminder.body));

  const before = mail.rcpt.length;
  const sent = await as("POST", `/organizations/${org.orgId}/events/${event.id}/reminders/${reminder.body.id}/send`);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.recipientCount, 1);
  assert.equal(sent.body.suppressedCount, 1);

  const addressed = mail.rcpt.slice(before);
  assert.deepEqual(addressed, ["stays@example.test"], `the unsubscribed address was written to: ${JSON.stringify(addressed)}`);

  const body = mail.bodies[mail.bodies.length - 1];
  assert.match(body, /unsubscribe/i, "the message should offer a way out");
  const stays = await one("select unsubscribe_token from contacts where organization_id = $1 and email = 'stays@example.test'", [org.orgId]);
  // Quoted-printable can break long URLs across lines, so match the token alone.
  assert.ok(body.replace(/=\r?\n/g, "").includes(stays.unsubscribe_token), "the link should carry that person's own token");
});

test("a bulk event email skips unsubscribed people and says how many", async () => {
  const org = await seedOrg("bulkmail");
  const event = await makeEvent(org.orgId, "Bulkmail event");
  const as = await signIn(url, org.email);
  await useLocalSmtp(as, org.orgId);

  await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests/bulk`, {
    guests: [
      { email: "reader@example.test", name: "Reader" },
      { email: "quitter@example.test", name: "Quitter" },
    ],
  });
  const quitter = await one("select unsubscribe_token from contacts where organization_id = $1 and email = 'quitter@example.test'", [org.orgId]);
  await client(url)("POST", `/public/unsubscribe/${quitter.unsubscribe_token}`, {});

  const before = mail.rcpt.length;
  const res = await as("POST", `/organizations/${org.orgId}/events/${event.id}/bulk-email`, {
    subject: "An update", htmlContent: "<p>Hello {{guest.name}}</p>",
    recipientFilter: { mode: "segment", segment: "all" }, saveAsCampaign: false,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.sent, 1);
  assert.equal(res.body.suppressed, 1);
  assert.deepEqual(mail.rcpt.slice(before), ["reader@example.test"]);
});

test("guests written before contacts existed are given one at startup", async () => {
  let contact = null;
  for (let i = 0; i < 40 && !contact; i++) {
    contact = await one("select id, name, company_id from contacts where organization_id = $1", [legacy.orgId]);
    if (!contact) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(contact, "the startup backfill did not create a contact for the existing guest");
  assert.equal(contact.name, "Old Timer");
  assert.equal((await one("select contact_id from guests where id = $1", [legacy.guest.id])).contact_id, contact.id);
  assert.ok(contact.company_id, "the practice on the guest row should have become a company");
});

test("contacts stay reachable when the Events module is switched off", async () => {
  const org = await seedOrg("coreonly");
  const event = await makeEvent(org.orgId, "Core event");
  const as = await signIn(url, org.email);
  await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests`, { email: "kept@example.test", name: "Kept" });

  await pool.query("update org_modules set status = 'disabled' where organization_id = $1", [org.orgId]);

  assert.equal((await as("GET", `/organizations/${org.orgId}/events`)).status, 403);
  const contacts = await as("GET", `/organizations/${org.orgId}/contacts`);
  assert.equal(contacts.status, 200, "contacts are platform core, not part of the Events module");
  assert.equal(contacts.body.contacts.length, 1);
  assert.equal((await as("GET", `/organizations/${org.orgId}/companies`)).status, 200);
});
