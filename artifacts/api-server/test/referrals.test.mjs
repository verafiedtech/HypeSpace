// The referrals module: referring practices, rep visits and what came back.
// The point of module two is that it shares the platform's contacts and
// companies, so these tests check the seam as hard as the feature.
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

/** An org with the events module, plus the referrals licence unless told otherwise. */
async function seedOrg(label, { referrals = "active" } = {}) {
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
  await pool.query("insert into org_modules (organization_id, module, status) values ($1, 'events', 'active')", [org.id]);
  if (referrals) {
    await pool.query("insert into org_modules (organization_id, module, status) values ($1, 'referrals', $2)", [org.id, referrals]);
  }
  return { email, userId: user.id, orgId: org.id };
}

/** Adds a teammate at the given role and returns a signed-in client. */
async function addMember(url, orgId, role) {
  const email = `${role}-${randomUUID().slice(0, 8)}@example.test`;
  const user = await one(
    "insert into users (email, name, password_hash, email_verified) values ($1, $2, $3, true) returning id",
    [email, role, await bcrypt.hash(PASSWORD, 4)],
  );
  await pool.query(
    "insert into team_members (user_id, organization_id, role, status) values ($1, $2, $3, 'active')",
    [user.id, orgId, role],
  );
  return { userId: user.id, as: await signIn(url, email) };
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

const thisMonth = () => {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

let url;

before(async () => {
  url = await startServer(8796);
});

after(async () => {
  for (const close of closers) close();
  await pool.end();
});

test("a practice first seen as an event guest's employer becomes a referral source, not a second company", async () => {
  const org = await seedOrg("shared");
  const as = await signIn(url, org.email);
  const event = await makeEvent(org.orgId, "Implant evening");

  // The events module meets Brightsmile Dental first.
  const guest = await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests`, {
    email: "dr.ellis@brightsmile.test", name: "Dr Ellis", company: "Brightsmile Dental",
  });
  assert.equal(guest.status, 201, JSON.stringify(guest.body));

  // The referrals module then tracks the same practice, typed the way a rep
  // would type it: different punctuation, same business.
  const created = await as("POST", `/organizations/${org.orgId}/referral-sources`, {
    companyName: "Brightsmile Dental.", city: "Leeds", category: "General dentist",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const companies = await all("select id, name, city from companies where organization_id = $1", [org.orgId]);
  assert.equal(companies.length, 1, "one practice is one company, whichever module met it first");
  assert.equal(companies[0].city, "Leeds", "the referral form filled in a detail the events module did not know");
  assert.equal(created.body.companyId, companies[0].id);

  // And the contact the events module created is on the referral source.
  const detail = await as("GET", `/organizations/${org.orgId}/referral-sources/${created.body.id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.people.map((p) => p.email), ["dr.ellis@brightsmile.test"]);
});

test("adding the same practice as a source twice is refused, and points at the existing one", async () => {
  const org = await seedOrg("dupe");
  const as = await signIn(url, org.email);

  const first = await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "Parkview Dental" });
  assert.equal(first.status, 201);
  const second = await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "parkview dental" });
  assert.equal(second.status, 409);
  assert.equal(second.body.error, "ALREADY_A_SOURCE");
  assert.equal(second.body.id, first.body.id, "the refusal says which record to open instead");
});

test("a rep logs their own calls but cannot touch the money figures", async () => {
  const org = await seedOrg("rep");
  const owner = await signIn(url, org.email);
  const source = await owner("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "Northgate Dental" });
  assert.equal(source.status, 201);

  const rep = await addMember(url, org.orgId, "member");

  const visit = await rep.as("POST", `/organizations/${org.orgId}/visits`, {
    companyId: source.body.companyId, kind: "drop_in", outcome: "met", notes: "Dropped off referral pads",
  });
  assert.equal(visit.status, 201, `a member is a rep: logging the call is the job. ${JSON.stringify(visit.body)}`);
  assert.equal(visit.body.userId, rep.userId, "the visit is credited to whoever logged it, not to a field in the body");

  const figures = await rep.as("PUT", `/organizations/${org.orgId}/referrals`, {
    companyId: source.body.companyId, month: thisMonth(), patients: 99, revenue: 50000,
  });
  assert.equal(figures.status, 403, "production figures are a manager's to record");

  const removal = await rep.as("DELETE", `/organizations/${org.orgId}/visits/${visit.body.id}`);
  assert.equal(removal.status, 403, "a rep may add to the record, not erase it");
});

test("a visit cannot be filed against someone who works somewhere else", async () => {
  const org = await seedOrg("mismatch");
  const as = await signIn(url, org.email);
  const event = await makeEvent(org.orgId, "Mixed evening");
  await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests`, {
    email: "someone@elsewhere.test", name: "Someone Else", company: "Elsewhere Dental",
  });
  const contact = await one("select id from contacts where organization_id = $1", [org.orgId]);
  const source = await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "Riverside Dental" });

  const res = await as("POST", `/organizations/${org.orgId}/visits`, {
    companyId: source.body.companyId, contactId: contact.id,
  });
  assert.equal(res.status, 400, "a note on the wrong person's history is worse than no note");
});

test("a visit to a known person updates the history the events module reads", async () => {
  const org = await seedOrg("lastseen");
  const as = await signIn(url, org.email);
  const event = await makeEvent(org.orgId, "Spring club");
  await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests`, {
    email: "dr.shah@summit.test", name: "Dr Shah", company: "Summit Dental",
  });
  const contact = await one("select id, company_id, last_seen_at from contacts where organization_id = $1", [org.orgId]);
  await pool.query("update contacts set last_seen_at = now() - interval '200 days' where id = $1", [contact.id]);

  await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyId: contact.company_id });
  const visit = await as("POST", `/organizations/${org.orgId}/visits`, {
    companyId: contact.company_id, contactId: contact.id, kind: "lunch",
  });
  assert.equal(visit.status, 201, JSON.stringify(visit.body));

  const after = await one("select last_seen_at from contacts where id = $1", [contact.id]);
  const ageDays = (Date.now() - new Date(after.last_seen_at).getTime()) / 86400000;
  assert.ok(ageDays < 1, "seeing someone in one module counts as seeing them, full stop");
});

test("recording patients makes a prospect an active source and records when it started", async () => {
  const org = await seedOrg("active");
  const as = await signIn(url, org.email);
  const source = await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "Oakwood Dental" });
  assert.equal(source.body.status, "prospect");

  const month = thisMonth();
  const recorded = await as("PUT", `/organizations/${org.orgId}/referrals`, {
    companyId: source.body.companyId, month, patients: 4, revenue: 7200.5,
  });
  assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
  assert.equal(recorded.body.revenue, 7200.5, "money survives the round trip exactly");

  const row = await one("select status, first_referred_at from referral_sources where id = $1", [source.body.id]);
  assert.equal(row.status, "active", "a practice that sent patients is not a prospect any more");
  assert.ok(row.first_referred_at, "the date it started referring is derived, not asked for");
});

test("re-entering a month corrects the figure instead of double counting it", async () => {
  const org = await seedOrg("correct");
  const as = await signIn(url, org.email);
  const source = await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "Harbour Dental" });
  const month = thisMonth();

  await as("PUT", `/organizations/${org.orgId}/referrals`, { companyId: source.body.companyId, month, patients: 3, revenue: 1000 });
  await as("PUT", `/organizations/${org.orgId}/referrals`, { companyId: source.body.companyId, month, patients: 5, revenue: 1800 });

  const rows = await all("select patients, revenue from referrals where organization_id = $1", [org.orgId]);
  assert.equal(rows.length, 1, "one figure per source per month");
  assert.equal(rows[0].patients, 5);
  assert.equal(Number(rows[0].revenue), 1800);
});

test("figures can only be recorded against a practice this org actually tracks", async () => {
  const org = await seedOrg("untracked");
  const other = await seedOrg("otherorg");
  const as = await signIn(url, org.email);
  const theirs = await signIn(url, other.email);
  const theirSource = await theirs("POST", `/organizations/${other.orgId}/referral-sources`, { companyName: "Not Yours Dental" });

  const res = await as("PUT", `/organizations/${org.orgId}/referrals`, {
    companyId: theirSource.body.companyId, month: thisMonth(), patients: 1,
  });
  assert.equal(res.status, 404, "another org's company is not a source here");
  const leaked = await all("select id from referrals where organization_id = $1", [org.orgId]);
  assert.equal(leaked.length, 0);

  // The same call against this org's own source succeeds, so the refusal
  // above is a real check and not the route simply being unreachable.
  const mine = await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "Mine Dental" });
  const ok = await as("PUT", `/organizations/${org.orgId}/referrals`, {
    companyId: mine.body.companyId, month: thisMonth(), patients: 1,
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});

test("the referrals module needs its own licence, and events keeps working without it", async () => {
  const org = await seedOrg("unlicensed", { referrals: null });
  const as = await signIn(url, org.email);

  const blocked = await as("GET", `/organizations/${org.orgId}/referral-sources`);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error, "MODULE_UNAVAILABLE");

  const events = await as("GET", `/organizations/${org.orgId}/events`);
  assert.equal(events.status, 200, "one module lapsing does not take the others with it");
});

test("a read-only referrals licence still shows the history but refuses new entries", async () => {
  const org = await seedOrg("readonly", { referrals: "read_only" });
  const as = await signIn(url, org.email);

  const list = await as("GET", `/organizations/${org.orgId}/referral-sources`);
  assert.equal(list.status, 200, "a lapsed licence must not hide the customer's own data");

  const write = await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "Too Late Dental" });
  assert.equal(write.status, 403);
  assert.equal(write.body.error, "MODULE_UNAVAILABLE");
});

test("one org cannot see another's referral sources or visits", async () => {
  const a = await seedOrg("orga");
  const b = await seedOrg("orgb");
  const asA = await signIn(url, a.email);
  const asB = await signIn(url, b.email);

  const theirs = await asB("POST", `/organizations/${b.orgId}/referral-sources`, { companyName: "Private Dental" });
  assert.equal(theirs.status, 201);

  const peek = await asA("GET", `/organizations/${b.orgId}/referral-sources`);
  assert.equal(peek.status, 403);

  const mine = await asA("GET", `/organizations/${a.orgId}/referral-sources`);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.total, 0, "another org's practices are not in my list");

  const byId = await asA("GET", `/organizations/${a.orgId}/referral-sources/${theirs.body.id}`);
  assert.equal(byId.status, 404, "an id from another org is not found, not fetched");
});

test("the list shows a practice with its visit recency and production", async () => {
  const org = await seedOrg("listing");
  const as = await signIn(url, org.email);
  const source = await as("POST", `/organizations/${org.orgId}/referral-sources`, {
    companyName: "Listed Dental", city: "Leeds", territory: "North",
  });
  await as("POST", `/organizations/${org.orgId}/visits`, { companyId: source.body.companyId });
  await as("PUT", `/organizations/${org.orgId}/referrals`, {
    companyId: source.body.companyId, month: thisMonth(), patients: 3, revenue: 4500,
  });

  const list = await as("GET", `/organizations/${org.orgId}/referral-sources`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.total, 1);
  const row = list.body.sources[0];
  assert.equal(row.companyName, "Listed Dental");
  assert.equal(row.city, "Leeds");
  assert.equal(row.territory, "North");
  assert.equal(row.visitCount, 1);
  assert.ok(row.lastVisitAt && !Number.isNaN(Date.parse(row.lastVisitAt)), "the list carries a usable visit date");
  assert.equal(row.patients, 3);
  assert.equal(row.revenue, 4500);
  assert.equal(row.status, "active");
});

test("attribution lines the calls up against what came back, and names the practices nobody has visited", async () => {
  const org = await seedOrg("attribution");
  const as = await signIn(url, org.email);
  const month = thisMonth();

  const visited = await as("POST", `/organizations/${org.orgId}/referral-sources`, {
    companyName: "Visited Dental", ownerUserId: org.userId,
  });
  const ignored = await as("POST", `/organizations/${org.orgId}/referral-sources`, { companyName: "Ignored Dental" });

  await as("POST", `/organizations/${org.orgId}/visits`, { companyId: visited.body.companyId, outcome: "met" });
  await as("POST", `/organizations/${org.orgId}/visits`, { companyId: visited.body.companyId, kind: "lunch" });
  await as("PUT", `/organizations/${org.orgId}/referrals`, {
    companyId: visited.body.companyId, month, patients: 6, revenue: 9000,
  });

  const res = await as("GET", `/organizations/${org.orgId}/territory?months=3`);
  assert.equal(res.status, 200, JSON.stringify(res.body));

  const current = res.body.months.find((m) => m.month === month);
  assert.equal(current.visits, 2);
  assert.equal(current.patients, 6);
  assert.equal(current.revenue, 9000);

  const owner = res.body.owners.find((o) => o.userId === org.userId);
  assert.equal(owner.sources, 1);
  assert.equal(owner.visits, 2);
  assert.equal(owner.revenue, 9000, "revenue follows the rep who owns the relationship");

  const names = res.body.needsAttention.map((n) => n.companyName);
  assert.ok(names.includes("Ignored Dental"), "a tracked practice with no calls is the whole point of the view");
  assert.ok(!names.includes("Visited Dental"));
});
