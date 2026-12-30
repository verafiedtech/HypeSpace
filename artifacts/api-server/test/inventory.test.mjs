// The inventory module: bin counts that keep their history, and orders that
// build themselves. Also the third test of the platform core — a supplier is
// a shared company, exactly as a referral source is.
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
      ...process.env, PORT: String(port), NODE_ENV: "production",
      SESSION_SECRET: "test", ENCRYPTION_KEY: "44".repeat(32), APP_BASE_URL: "https://app.example.test",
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

async function seedOrg(label, { inventory = "active" } = {}) {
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
  if (inventory) {
    await pool.query("insert into org_modules (organization_id, module, status) values ($1, 'inventory', $2)", [org.id, inventory]);
  }
  return { email, userId: user.id, orgId: org.id };
}

async function signIn(url, email) {
  const c = client(url);
  const res = await c("POST", "/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return c;
}

async function addMember(url, orgId, role) {
  const email = `${role}-${randomUUID().slice(0, 8)}@example.test`;
  const user = await one(
    "insert into users (email, name, password_hash, email_verified) values ($1, $2, $3, true) returning id",
    [email, role, await bcrypt.hash(PASSWORD, 4)],
  );
  await pool.query("insert into team_members (user_id, organization_id, role, status) values ($1, $2, $3, 'active')", [user.id, orgId, role]);
  return { userId: user.id, as: await signIn(url, email) };
}

/** A supplier and one item, ready to count. */
async function stocked(as, orgId, item = {}) {
  const supplier = await as("POST", `/organizations/${orgId}/suppliers`, { name: item.supplier ?? "Darby Dental" });
  assert.equal(supplier.status, 201, JSON.stringify(supplier.body));
  const created = await as("POST", `/organizations/${orgId}/stock-items`, {
    binNumber: item.binNumber ?? 88,
    name: item.name ?? "Composite A2",
    supplierId: supplier.body.id,
    quantityOnHand: item.quantityOnHand ?? 5,
    minQuantity: item.minQuantity ?? 2,
    maxQuantity: item.maxQuantity ?? 10,
    cost: item.cost ?? 12.5,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return { supplier: supplier.body, item: created.body };
}

let url;
before(async () => { url = await startServer(8797); });
after(async () => { for (const close of closers) close(); await pool.end(); });

test("a distributor already known to the platform becomes a supplier, not a second company", async () => {
  const org = await seedOrg("shared-supplier");
  const as = await signIn(url, org.email);
  const event = await one(
    `insert into events (organization_id, title, slug, status, start_date, end_date)
     values ($1, 'Supplier evening', $2, 'published', now() + interval '5 days', now() + interval '6 days') returning id`,
    [org.orgId, `supplier-evening-${randomUUID().slice(0, 8)}`],
  );
  // The events module meets the rep first.
  await as("POST", `/organizations/${org.orgId}/events/${event.id}/guests`, {
    email: "rep@darby.test", name: "Sam Rep", company: "Darby Dental",
  });
  const contact = await one("select id from contacts where organization_id = $1", [org.orgId]);

  const supplier = await as("POST", `/organizations/${org.orgId}/suppliers`, {
    name: "darby dental", accountNumber: "ACC-9", repContactId: contact.id,
  });
  assert.equal(supplier.status, 201, JSON.stringify(supplier.body));

  const companies = await all("select id, name from companies where organization_id = $1", [org.orgId]);
  assert.equal(companies.length, 1, "one distributor is one company, whichever module met it first");

  const list = await as("GET", `/organizations/${org.orgId}/suppliers`);
  assert.equal(list.body.suppliers[0].repEmail, "rep@darby.test", "the rep is the shared contact, not a name typed again");
});

test("taking the last few off the shelf puts the item on a draft order", async () => {
  const org = await seedOrg("reorder");
  const as = await signIn(url, org.email);
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 5, minQuantity: 2, maxQuantity: 10 });

  const above = await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 2 });
  assert.equal(above.status, 201, JSON.stringify(above.body));
  assert.equal(above.body.item.quantityOnHand, 3);
  assert.equal(above.body.reorder, null, "still above the reorder point, so nothing is ordered");

  const atPoint = await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 1 });
  assert.equal(atPoint.body.item.quantityOnHand, 2);
  assert.ok(atPoint.body.reorder, "at the reorder point the item goes on an order without anyone asking");
  assert.equal(atPoint.body.reorder.quantityOrdered, 8, "ordered back up to the bin's level, not an arbitrary amount");

  const orders = await as("GET", `/organizations/${org.orgId}/purchase-orders?status=draft`);
  assert.equal(orders.body.orders.length, 1);
  assert.equal(orders.body.orders[0].lineCount, 1);
  assert.equal(orders.body.orders[0].total, 8 * 12.5);
});

test("an item dipping twice is ordered once, for the amount still needed", async () => {
  const org = await seedOrg("twice");
  const as = await signIn(url, org.email);
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 3, minQuantity: 2, maxQuantity: 10 });

  await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 1 });
  const second = await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 1 });
  assert.equal(second.body.item.quantityOnHand, 1);

  const lines = await all(
    `select l.quantity_ordered from purchase_order_lines l
     join purchase_orders o on o.id = l.purchase_order_id where o.organization_id = $1`,
    [org.orgId],
  );
  assert.equal(lines.length, 1, "one line, not one per dip");
  assert.equal(lines[0].quantity_ordered, 9, "the line is set to what is needed now, not added to each time");
});

test("two suppliers get two orders, so each goes to the right place", async () => {
  const org = await seedOrg("twosup");
  const as = await signIn(url, org.email);
  const a = await stocked(as, org.orgId, { supplier: "Darby Dental", binNumber: 1, quantityOnHand: 1, minQuantity: 2 });
  const b = await stocked(as, org.orgId, { supplier: "Nashville Dental", binNumber: 2, quantityOnHand: 1, minQuantity: 2 });

  await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: a.item.id, type: "use", quantity: 1 });
  await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: b.item.id, type: "use", quantity: 1 });

  const orders = await as("GET", `/organizations/${org.orgId}/purchase-orders?status=draft`);
  assert.equal(orders.body.orders.length, 2, "an order is per supplier — you cannot send one basket to two distributors");
  assert.deepEqual(orders.body.orders.map((o) => o.lineCount).sort(), [1, 1]);
});

test("a delivery arriving never orders more, even when the bin is still low", async () => {
  const org = await seedOrg("delivery");
  const as = await signIn(url, org.email);
  // Starts comfortably stocked, so the only thing that can put it on an
  // order is the use below — not the act of adding it.
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 10, minQuantity: 5, maxQuantity: 20 });
  assert.equal((await all("select id from purchase_orders where organization_id = $1", [org.orgId])).length, 0);

  const used = await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 6 });
  assert.equal(used.body.item.quantityOnHand, 4);
  assert.ok(used.body.reorder, "taking it below the point puts it on an order");
  const firstOrder = used.body.reorder;

  // One box turns up. The bin is still at its reorder point, which is the
  // case that would wrongly look like "time to order" if receiving counted.
  const received = await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "receive", quantity: 1 });
  assert.equal(received.status, 201, JSON.stringify(received.body));
  assert.equal(received.body.item.quantityOnHand, 5);
  assert.equal(received.body.reorder, null, "stock going up must never trigger an order");

  const orders = await all("select id from purchase_orders where organization_id = $1", [org.orgId]);
  assert.equal(orders.length, 1, "and certainly not a second one");
  const lines = await all(
    "select quantity_ordered from purchase_order_lines where purchase_order_id = $1", [firstOrder.purchaseOrderId],
  );
  assert.equal(lines[0].quantity_ordered, 16, "the open order is left exactly as it was");
});

test("you cannot take more than the bin holds; a recount is how that is fixed", async () => {
  const org = await seedOrg("short");
  const as = await signIn(url, org.email);
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 2, minQuantity: 0 });

  const tooMany = await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 5 });
  assert.equal(tooMany.status, 409);
  assert.equal(tooMany.body.error, "INSUFFICIENT_STOCK");

  const still = await one("select quantity_on_hand from stock_items where id = $1", [item.id]);
  assert.equal(still.quantity_on_hand, 2, "a refused movement changes nothing");

  const recount = await as("POST", `/organizations/${org.orgId}/stock-movements`, {
    itemId: item.id, type: "adjust", countedQuantity: 7, note: "Found a box in the cupboard",
  });
  assert.equal(recount.status, 201, JSON.stringify(recount.body));
  assert.equal(recount.body.item.quantityOnHand, 7);
  assert.equal(recount.body.movement.quantityChange, 5, "the history records the correction, not just the new number");
  assert.equal(recount.body.movement.newBalance, 7);
});

test("the count cannot be edited behind the history's back", async () => {
  const org = await seedOrg("nocheat");
  const as = await signIn(url, org.email);
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 4 });

  const edit = await as("PUT", `/organizations/${org.orgId}/stock-items/${item.id}`, { quantityOnHand: 99 });
  assert.equal(edit.status, 400);
  assert.equal(edit.body.error, "USE_A_MOVEMENT");

  const row = await one("select quantity_on_hand from stock_items where id = $1", [item.id]);
  assert.equal(row.quantity_on_hand, 4);

  const rename = await as("PUT", `/organizations/${org.orgId}/stock-items/${item.id}`, { name: "Composite A3", minQuantity: 3 });
  assert.equal(rename.status, 200, "everything else about an item is still editable");
  assert.equal(rename.body.name, "Composite A3");
});

test("an assistant counts stock but does not place the order", async () => {
  const org = await seedOrg("assistant");
  const owner = await signIn(url, org.email);
  const { item } = await stocked(owner, org.orgId, { quantityOnHand: 3, minQuantity: 2 });
  const assistant = await addMember(url, org.orgId, "member");

  const used = await assistant.as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 1 });
  assert.equal(used.status, 201, `counting stock is the assistant's job. ${JSON.stringify(used.body)}`);

  const draft = await all("select id from purchase_orders where organization_id = $1", [org.orgId]);
  const place = await assistant.as("POST", `/organizations/${org.orgId}/purchase-orders/${draft[0].id}/place`);
  assert.equal(place.status, 403, "spending money is not");

  const added = await assistant.as("POST", `/organizations/${org.orgId}/stock-items`, { binNumber: 99, name: "New thing" });
  assert.equal(added.status, 403, "nor is changing what the practice stocks");
});

test("an order is placed once, cannot be edited after, and books in through the bin's history", async () => {
  const org = await seedOrg("placing");
  const as = await signIn(url, org.email);
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 2, minQuantity: 2, maxQuantity: 6 });
  await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 1 });

  const draft = await one("select id from purchase_orders where organization_id = $1", [org.orgId]);
  const placed = await as("POST", `/organizations/${org.orgId}/purchase-orders/${draft.id}/place`);
  assert.equal(placed.status, 200, JSON.stringify(placed.body));
  assert.equal(placed.body.status, "placed");

  const again = await as("POST", `/organizations/${org.orgId}/purchase-orders/${draft.id}/place`);
  assert.equal(again.status, 409, "placing twice would order twice");

  const edit = await as("PUT", `/organizations/${org.orgId}/purchase-orders/${draft.id}/lines`, { itemId: item.id, quantityOrdered: 50 });
  assert.equal(edit.status, 409, "an order already with the supplier cannot be quietly changed");

  const before = await one("select quantity_on_hand from stock_items where id = $1", [item.id]);
  const detail = await as("GET", `/organizations/${org.orgId}/purchase-orders/${draft.id}`);
  const ordered = detail.body.lines[0].quantityOrdered;

  const receipt = await as("POST", `/organizations/${org.orgId}/purchase-orders/${draft.id}/receive`, {
    lines: [{ itemId: item.id, quantityReceived: ordered }],
  });
  assert.equal(receipt.status, 200, JSON.stringify(receipt.body));
  assert.equal(receipt.body.status, "received");

  const after = await one("select quantity_on_hand from stock_items where id = $1", [item.id]);
  assert.equal(after.quantity_on_hand, before.quantity_on_hand + ordered);

  const moves = await all(
    "select type, quantity_change, note from stock_movements where item_id = $1 order by id desc limit 1",
    [item.id],
  );
  assert.equal(moves[0].type, "receive", "the delivery is in the bin's history, not only on the order");
  assert.equal(moves[0].quantity_change, ordered);
});

test("a short delivery leaves the order open with what is still owed", async () => {
  const org = await seedOrg("short-delivery");
  const as = await signIn(url, org.email);
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 2, minQuantity: 2, maxQuantity: 12 });
  await as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 1 });
  const draft = await one("select id from purchase_orders where organization_id = $1", [org.orgId]);
  await as("POST", `/organizations/${org.orgId}/purchase-orders/${draft.id}/place`);

  const partial = await as("POST", `/organizations/${org.orgId}/purchase-orders/${draft.id}/receive`, {
    lines: [{ itemId: item.id, quantityReceived: 3 }],
  });
  assert.equal(partial.body.complete, false);
  assert.equal(partial.body.status, "placed", "the order stays open until the rest turns up");

  const detail = await as("GET", `/organizations/${org.orgId}/purchase-orders/${draft.id}`);
  assert.equal(detail.body.lines[0].quantityReceived, 3);
});

test("an empty draft cannot be placed", async () => {
  const org = await seedOrg("empty");
  const as = await signIn(url, org.email);
  const supplier = await as("POST", `/organizations/${org.orgId}/suppliers`, { name: "Quiet Supplies" });
  const order = await one(
    "insert into purchase_orders (organization_id, supplier_id, status) values ($1, $2, 'draft') returning id",
    [org.orgId, supplier.body.id],
  );
  const res = await as("POST", `/organizations/${org.orgId}/purchase-orders/${order.id}/place`);
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "EMPTY_ORDER");
});

test("two people counting the same bin at once cannot lose a count", async () => {
  const org = await seedOrg("race");
  const as = await signIn(url, org.email);
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 20, minQuantity: 0 });

  const takes = Array.from({ length: 8 }, () =>
    as("POST", `/organizations/${org.orgId}/stock-movements`, { itemId: item.id, type: "use", quantity: 1 }));
  const results = await Promise.all(takes);
  assert.ok(results.every((r) => r.status === 201), "every take succeeded");

  const row = await one("select quantity_on_hand from stock_items where id = $1", [item.id]);
  assert.equal(row.quantity_on_hand, 12, "eight taken from twenty is twelve, however they interleaved");

  const balances = (await all(
    "select new_balance from stock_movements where item_id = $1 order by new_balance desc", [item.id],
  )).map((r) => r.new_balance);
  assert.deepEqual(balances, [19, 18, 17, 16, 15, 14, 13, 12], "and each movement recorded a distinct running balance");
});

test("an item that is already low when it is added goes straight on an order", async () => {
  const org = await seedOrg("born-low");
  const as = await signIn(url, org.email);
  const supplier = await as("POST", `/organizations/${org.orgId}/suppliers`, { name: "Darby Dental" });

  const created = await as("POST", `/organizations/${org.orgId}/stock-items`, {
    binNumber: 5, name: "Already short", supplierId: supplier.body.id,
    quantityOnHand: 1, minQuantity: 4, maxQuantity: 10, cost: 2,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.ok(created.body.reorder, "adding something already below its point must not wait for someone to take one");
  assert.equal(created.body.reorder.quantityOrdered, 9);

  const lines = await all(
    `select l.quantity_ordered from purchase_order_lines l
     join purchase_orders o on o.id = l.purchase_order_id where o.organization_id = $1`,
    [org.orgId],
  );
  assert.equal(lines.length, 1);
});

test("raising the reorder point above what is on the shelf orders the difference", async () => {
  const org = await seedOrg("raised");
  const as = await signIn(url, org.email);
  const { item } = await stocked(as, org.orgId, { quantityOnHand: 5, minQuantity: 2, maxQuantity: 10 });
  assert.equal((await all("select id from purchase_orders where organization_id = $1", [org.orgId])).length, 0);

  const raised = await as("PUT", `/organizations/${org.orgId}/stock-items/${item.id}`, { minQuantity: 8 });
  assert.equal(raised.status, 200, JSON.stringify(raised.body));
  assert.ok(raised.body.reorder, "deciding you need more of something is a reason to order it");
  assert.equal(raised.body.reorder.quantityOrdered, 5, "ordered back up to the bin's level");
});

test("an item with no supplier is never ordered, however low it gets", async () => {
  const org = await seedOrg("nosupplier");
  const as = await signIn(url, org.email);
  const created = await as("POST", `/organizations/${org.orgId}/stock-items`, {
    binNumber: 6, name: "Bought locally", quantityOnHand: 0, minQuantity: 5,
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.reorder, null, "there is nobody to order it from");

  const orders = await all("select id from purchase_orders where organization_id = $1", [org.orgId]);
  assert.equal(orders.length, 0, "an order with no supplier could not be sent anywhere");
});

test("the inventory module needs its own licence, and the others keep working", async () => {
  const org = await seedOrg("unlicensed-inv", { inventory: null });
  const as = await signIn(url, org.email);

  const blocked = await as("GET", `/organizations/${org.orgId}/stock-items`);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error, "MODULE_UNAVAILABLE");

  const events = await as("GET", `/organizations/${org.orgId}/events`);
  assert.equal(events.status, 200);
});

test("one org cannot see or touch another's stock", async () => {
  const a = await seedOrg("inv-a");
  const b = await seedOrg("inv-b");
  const asA = await signIn(url, a.email);
  const asB = await signIn(url, b.email);
  const theirs = await stocked(asB, b.orgId, { binNumber: 42, name: "Their composite" });

  const peek = await asA("GET", `/organizations/${b.orgId}/stock-items`);
  assert.equal(peek.status, 403);

  const mine = await asA("GET", `/organizations/${a.orgId}/stock-items`);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.items.length, 0);

  const take = await asA("POST", `/organizations/${a.orgId}/stock-movements`, {
    itemId: theirs.item.id, type: "use", quantity: 1,
  });
  assert.equal(take.status, 404, "an item id from another org is not found, not moved");

  const untouched = await one("select quantity_on_hand from stock_items where id = $1", [theirs.item.id]);
  assert.equal(untouched.quantity_on_hand, 5);
});

test("a bin number belongs to one item", async () => {
  const org = await seedOrg("bins");
  const as = await signIn(url, org.email);
  await stocked(as, org.orgId, { binNumber: 7, name: "First" });
  const clash = await as("POST", `/organizations/${org.orgId}/stock-items`, { binNumber: 7, name: "Second" });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error, "BIN_TAKEN");
});
