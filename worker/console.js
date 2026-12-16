/* The operations console's server side: every /api/admin/* route.

   GET   /api/admin/me                    who is signed in, and their role
   GET   /api/admin/orders                the board and list: newest 500 orders
   GET   /api/admin/orders/<id>           one order with its timeline
   PATCH /api/admin/orders/<id>           move a stage, record payment or shipping
   POST  /api/admin/orders/<id>/notes     add a note to the timeline
   GET   /api/admin/staff                 the team (Owner only)
   POST  /api/admin/staff                 add a person (Owner only)
   PATCH /api/admin/staff/<email>         change name, role, on or off (Owner only)
   POST  /api/admin/orders                an order taken on WhatsApp, phone or Instagram
   GET   /api/admin/customers             the customer list (worker/customers.js)
   GET   /api/admin/customers/<id>        one customer, orders and timeline
   PATCH /api/admin/customers/<id>        edit details or marketing permission
   POST  /api/admin/customers/<id>/notes  add a note to the customer's timeline
   POST  /api/admin/import                WhatsApp import, 50 rows a call (Owner only)
   GET   /api/admin/analytics             the Analytics tab (Owner only)
   GET   /api/admin/export/customers      CSV, optionally offers-yes only (Owner only)

   Every order this file returns goes through present(): only the Owner
   receives the IP address.

   Two locks. Cloudflare Access decides who can reach /admin at all and
   index.js checks its token again. This file is the second lock: the email
   in that token must be an active row in the staff table, and its role
   decides what the request may do. Anything not allowed here is refused,
   whatever the page shows; the page only hides buttons.

   Every change writes its timeline row in the same D1 batch as the change,
   guarded on the order's version, so a change and its record land together
   or not at all, and two people editing one order cannot overwrite each
   other without seeing it. */

import site from '../data/site-data.json' with { type: 'json' };
import { json, text, sameOrigin, readJson, productName } from './orders.js';
import { mailReady, sendMail, testMessage } from './mail.js';
import { scoreOrders, present, listCustomers, getCustomer, changeCustomer, addCustomerNote, staffOrder, importRows,
  analytics, exportCustomers } from './customers.js';

export const STAGES = ['new', 'contacted', 'confirmed', 'packed', 'shipped', 'delivered', 'on_hold', 'cancelled', 'returned'];
const MAIN = ['new', 'contacted', 'confirmed', 'packed', 'shipped', 'delivered'];
const PRE_SHIP = ['new', 'contacted', 'confirmed', 'packed'];
const CLOSED = ['cancelled', 'returned'];
export const PAY_STATUS = ['unpaid', 'paid', 'refunded'];
export const PAY_METHODS = ['bank', 'upi', 'card', 'cash', 'cod', 'other'];
const ROLES = ['owner', 'staff'];

// When the board flags an order as late. New: the reply promise on the
// order page ("within 24 hours", data.order.contactPromise). Shipped: the
// delivery promise on the product pages, 3 to 5 days in India and 6 to 8
// days elsewhere, flagged at the top of each range.
export const LATE = { newHours: 24, shippedDaysIndia: 5, shippedDaysOther: 8 };

const ID_RE = /^SOK-\d{6}-[A-HJ-NP-Z2-9]{4}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LIST_LIMIT = 500;
const SEEN_EVERY_MS = 15 * 60 * 1000;

function err(status, code, message, extra) {
  return json(Object.assign({ error: code, message: message }, extra || {}), status);
}

function idx(stage) { return MAIN.indexOf(stage); }

export async function staffFor(env, email) {
  if (!email) return null;
  const row = await env.ORDERS.prepare('SELECT email, name, role, active FROM staff WHERE email = ?')
    .bind(String(email).toLowerCase()).first();
  return row && row.active === 1 ? row : null;
}

export async function handleAdmin(request, env, path, email) {
  if (!env.ORDERS) return err(503, 'not_ready', 'The order store is not connected.');
  let me;
  try {
    me = await staffFor(env, email);
  } catch (e) {
    // The staff table does not exist until migration 002 has run.
    return err(503, 'not_ready', 'The console database is not set up yet.');
  }
  if (!me) return err(403, 'not_staff', 'This address is signed in but is not on the team.', { email: email || null });

  const method = request.method;
  if (method !== 'GET' && method !== 'HEAD' && !sameOrigin(request)) return err(403, 'forbidden', 'Wrong origin.');

  if (path === '/api/admin/me') return getMe(env, me, method);
  if (path === '/api/admin/orders') {
    if (method === 'GET') return listOrders(env, me);
    if (method === 'POST') return staffOrder(request, env, me);
    return err(405, 'method', 'Use GET or POST.');
  }
  if (path === '/api/admin/customers') {
    if (method !== 'GET') return err(405, 'method', 'Use GET.');
    return listCustomers(env);
  }
  let c = /^\/api\/admin\/customers\/([0-9]{1,12})(\/notes)?$/.exec(path);
  if (c) {
    const cid = Number(c[1]);
    if (c[2]) return method === 'POST' ? addCustomerNote(request, env, me, cid) : err(405, 'method', 'Use POST.');
    if (method === 'GET') return getCustomer(env, cid, me);
    if (method === 'PATCH') return changeCustomer(request, env, me, cid);
    return err(405, 'method', 'Use GET or PATCH.');
  }
  if (path === '/api/admin/alerts/test') {
    if (me.role !== 'owner') return err(403, 'owner_only', 'Only the Owner can send a test alert.');
    if (method !== 'POST') return err(405, 'method', 'Use POST.');
    if (!mailReady(env)) return err(409, 'alerts_off', 'Email alerts are off: the ZeptoMail key is not set in Cloudflare yet.');
    const sent = await sendMail(env, testMessage(me));
    return sent.ok ? json({ ok: true, to: me.email }) : err(502, 'alert_failed', 'ZeptoMail did not accept the email (' + sent.status + ').');
  }
  if (path === '/api/admin/import' || path === '/api/admin/analytics' || path === '/api/admin/export/customers') {
    if (me.role !== 'owner') return err(403, 'owner_only', 'Only the Owner can use this.');
    if (path === '/api/admin/import') return method === 'POST' ? importRows(request, env, me) : err(405, 'method', 'Use POST.');
    if (method !== 'GET') return err(405, 'method', 'Use GET.');
    if (path === '/api/admin/analytics') return analytics(env);
    return exportCustomers(env, me, new URL(request.url));
  }
  let m = /^\/api\/admin\/orders\/([^/]+)\/notes$/.exec(path);
  if (m) {
    if (method !== 'POST') return err(405, 'method', 'Use POST.');
    return addNote(request, env, me, decodeURIComponent(m[1]));
  }
  m = /^\/api\/admin\/orders\/([^/]+)$/.exec(path);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (method === 'GET') return getOrder(env, id, me);
    if (method === 'PATCH') return changeOrder(request, env, me, id);
    return err(405, 'method', 'Use GET or PATCH.');
  }
  if (path === '/api/admin/staff' || path.indexOf('/api/admin/staff/') === 0) {
    if (me.role !== 'owner') return err(403, 'owner_only', 'Only the Owner can manage the team.');
    if (path === '/api/admin/staff') {
      if (method === 'GET') return listStaff(env);
      if (method === 'POST') return addStaff(request, env, me);
      return err(405, 'method', 'Use GET or POST.');
    }
    if (method !== 'PATCH') return err(405, 'method', 'Use PATCH.');
    return changeStaff(request, env, me, decodeURIComponent(path.slice('/api/admin/staff/'.length)));
  }
  return err(404, 'not_found', 'No such route.');
}

async function getMe(env, me, method) {
  if (method !== 'GET') return err(405, 'method', 'Use GET.');
  const now = new Date();
  const cut = new Date(now.getTime() - SEEN_EVERY_MS).toISOString();
  await env.ORDERS.prepare('UPDATE staff SET last_seen = ? WHERE email = ? AND (last_seen IS NULL OR last_seen < ?)')
    .bind(now.toISOString(), me.email, cut).run();
  return json({ email: me.email, name: me.name, role: me.role, alerts: mailReady(env) });
}

function meta() {
  const products = {};
  (site.products || []).forEach(function (p) { products[p.id] = productName(p); });
  return { products: products, stages: STAGES, payStatus: PAY_STATUS, payMethods: PAY_METHODS, late: LATE };
}

async function names(env) {
  const res = await env.ORDERS.prepare('SELECT email, name FROM staff').all();
  const out = {};
  (res.results || []).forEach(function (r) { out[r.email] = r.name; });
  return out;
}

async function listOrders(env, me) {
  const res = await env.ORDERS.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT ?').bind(LIST_LIMIT).all();
  const orders = scoreOrders(res.results || []).map(function (o) { return present(o, me.role); });
  return json(Object.assign({ orders: orders, limit: LIST_LIMIT }, meta()));
}

// One order, scored against the other orders from the same phone or IP.
async function shown(env, o, me) {
  const res = await env.ORDERS.prepare('SELECT * FROM orders WHERE phone = ? OR (ip IS NOT NULL AND ip = ?) OR id = ?')
    .bind(o.phone, o.ip || '', o.id).all();
  const all = scoreOrders(res.results || [o]);
  const mine = all.filter(function (x) { return x.id === o.id; })[0] || scoreOrders([o])[0];
  return present(mine, me.role);
}

async function loadOrder(env, id) {
  if (!ID_RE.test(id)) return null;
  return env.ORDERS.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
}

async function loadEvents(env, id) {
  const res = await env.ORDERS.prepare('SELECT id, at, actor, kind, detail FROM order_events WHERE order_id = ? ORDER BY id')
    .bind(id).all();
  return (res.results || []).map(function (e) {
    let d = {};
    try { d = JSON.parse(e.detail); } catch (x) { d = { text: String(e.detail) }; }
    return { id: e.id, at: e.at, actor: e.actor, kind: e.kind, detail: d };
  });
}

async function getOrder(env, id, me) {
  const o = await loadOrder(env, id);
  if (!o) return err(404, 'not_found', 'No such order.');
  return json({ order: await shown(env, o, me), events: await loadEvents(env, id), names: await names(env) });
}

// The rules for a stage move, applied to the order as it will be after the
// same request's payment and shipping fields. Returns null when allowed, or
// { code, message, fields } when not.
export function checkMove(o, to, reason, role) {
  const from = o.status;
  if (STAGES.indexOf(to) === -1) return { code: 'bad_stage', message: 'Unknown stage.' };
  if (CLOSED.indexOf(from) !== -1 && role !== 'owner') {
    return { code: 'owner_only', message: 'Only the Owner can reopen a cancelled or returned order.' };
  }
  const missing = [];
  if (to === 'on_hold') {
    if (PRE_SHIP.indexOf(from) === -1) return { code: 'bad_move', message: 'Only an order that has not shipped can go on hold.' };
    if (!reason) missing.push('reason');
  } else if (to === 'cancelled') {
    if (PRE_SHIP.indexOf(from) === -1 && from !== 'on_hold') {
      return { code: 'bad_move', message: 'A shipped order cannot be cancelled. Mark it returned instead.' };
    }
    if (!reason) missing.push('reason');
  } else if (to === 'returned') {
    if (from !== 'shipped' && from !== 'delivered') return { code: 'bad_move', message: 'Only a shipped or delivered order can be returned.' };
    if (!reason) missing.push('reason');
  } else {
    // A main stage. Requirements add up, so skipping ahead needs them all.
    if (idx(to) >= idx('confirmed') && !o.payment_method) missing.push('payment_method');
    if (idx(to) >= idx('packed') && o.payment_status !== 'paid' && o.payment_method !== 'cod') missing.push('payment_status');
    if (idx(to) >= idx('shipped')) {
      if (!o.courier) missing.push('courier');
      if (!o.tracking) missing.push('tracking');
    }
  }
  if (missing.length) return { code: 'missing', message: 'Fill these first.', fields: missing };
  return null;
}

async function changeOrder(request, env, me, id) {
  const r = await readJson(request);
  if (r.error) return r.error;
  const b = r.body;
  const o = await loadOrder(env, id);
  if (!o) return err(404, 'not_found', 'No such order.');
  if (b.version !== o.version) {
    return err(409, 'stale', 'Someone else changed this order. Showing the latest.', { order: present(o, me.role) });
  }

  const next = Object.assign({}, o);
  const events = [];

  if ('payment_method' in b || 'payment_status' in b) {
    const pm = 'payment_method' in b ? (b.payment_method || null) : o.payment_method;
    const ps = 'payment_status' in b ? b.payment_status : o.payment_status;
    if (pm !== null && PAY_METHODS.indexOf(pm) === -1) return err(400, 'bad_field', 'Unknown payment method.', { fields: ['payment_method'] });
    if (PAY_STATUS.indexOf(ps) === -1) return err(400, 'bad_field', 'Unknown payment status.', { fields: ['payment_status'] });
    if (pm !== o.payment_method || ps !== o.payment_status) {
      next.payment_method = pm;
      next.payment_status = ps;
      events.push(['payment', { from: { status: o.payment_status, method: o.payment_method }, to: { status: ps, method: pm } }]);
    }
  }

  if ('courier' in b || 'tracking' in b) {
    const c = 'courier' in b ? text(b.courier) : (o.courier || '');
    const t = 'tracking' in b ? text(b.tracking) : (o.tracking || '');
    if (c.length > 60) return err(400, 'bad_field', 'Keep the courier name under 60 characters.', { fields: ['courier'] });
    if (t.length > 80) return err(400, 'bad_field', 'Keep the tracking number under 80 characters.', { fields: ['tracking'] });
    if ((c || null) !== o.courier || (t || null) !== o.tracking) {
      next.courier = c || null;
      next.tracking = t || null;
      events.push(['shipping', { from: { courier: o.courier, tracking: o.tracking }, to: { courier: next.courier, tracking: next.tracking } }]);
    }
  }

  const reason = text(b.reason);
  if (reason.length > 300) return err(400, 'bad_field', 'Keep the reason under 300 characters.', { fields: ['reason'] });

  const now = new Date().toISOString();
  if ('stage' in b && b.stage !== o.status) {
    const to = b.stage;
    const bad = checkMove(next, to, reason, me.role);
    if (bad) return err(bad.code === 'owner_only' ? 403 : 400, bad.code, bad.message, bad.fields ? { fields: bad.fields } : null);
    next.status = to;
    next.stage_at = now;
    next.hold_from = to === 'on_hold' ? o.status : null;
    const d = { from: o.status, to: to };
    if (reason) d.reason = reason;
    events.push(['stage', d]);
  }

  if (!events.length) return json({ order: await shown(env, o, me), events: [], changed: false });

  // Timeline rows first, each only if the order is still at the version we
  // read; then the update, which moves the version on. In one batch, so a
  // race leaves nothing behind: the inserts and the update all match nothing.
  const db = env.ORDERS;
  const steps = events.map(function (e) {
    return db.prepare('INSERT INTO order_events (order_id, at, actor, kind, detail) ' +
      'SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND version = ?)')
      .bind(id, now, me.email, e[0], JSON.stringify(e[1]), id, o.version);
  });
  steps.push(db.prepare('UPDATE orders SET status = ?, stage_at = ?, hold_from = ?, payment_status = ?, payment_method = ?, ' +
    'courier = ?, tracking = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?')
    .bind(next.status, next.stage_at, next.hold_from, next.payment_status, next.payment_method,
      next.courier, next.tracking, now, id, o.version));
  const out = await db.batch(steps);
  const last = out[out.length - 1];
  if (!last || !last.meta || !last.meta.changes) {
    return err(409, 'stale', 'Someone else changed this order. Showing the latest.', { order: present(await loadOrder(env, id), me.role) });
  }
  return json({ order: await shown(env, await loadOrder(env, id), me), events: await loadEvents(env, id), changed: true });
}

async function addNote(request, env, me, id) {
  const r = await readJson(request);
  if (r.error) return r.error;
  const t = text(r.body.text, true);
  if (!t) return err(400, 'missing', 'Write the note first.', { fields: ['text'] });
  if (t.length > 1000) return err(400, 'bad_field', 'Keep notes under 1,000 characters.', { fields: ['text'] });
  if (!ID_RE.test(id)) return err(404, 'not_found', 'No such order.');
  const out = await env.ORDERS.prepare('INSERT INTO order_events (order_id, at, actor, kind, detail) ' +
    'SELECT ?, ?, ?, \'note\', ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?)')
    .bind(id, new Date().toISOString(), me.email, JSON.stringify({ text: t }), id).run();
  if (!out || !out.meta || !out.meta.changes) return err(404, 'not_found', 'No such order.');
  return json({ events: await loadEvents(env, id) }, 201);
}

async function listStaff(env) {
  const res = await env.ORDERS.prepare('SELECT email, name, role, active, added_at, added_by, last_seen FROM staff ORDER BY role, name').all();
  return json({ staff: res.results || [], roles: ROLES });
}

function staffFields(b, partial) {
  const v = {}, e = [];
  if (!partial || 'name' in b) {
    v.name = text(b.name);
    if (v.name.length < 2 || v.name.length > 60) e.push('name');
  }
  if (!partial || 'role' in b) {
    v.role = b.role;
    if (ROLES.indexOf(v.role) === -1) e.push('role');
  }
  if (partial && 'active' in b) {
    if (b.active !== true && b.active !== false) e.push('active');
    v.active = b.active ? 1 : 0;
  }
  return { value: v, errors: e };
}

async function addStaff(request, env, me) {
  const r = await readJson(request);
  if (r.error) return r.error;
  const email = text(r.body.email).toLowerCase();
  const f = staffFields(r.body, false);
  if (!EMAIL_RE.test(email) || email.length > 254) f.errors.push('email');
  if (f.errors.length) return err(400, 'bad_field', 'Check the highlighted fields.', { fields: f.errors });
  try {
    await env.ORDERS.prepare('INSERT INTO staff (email, name, role, active, added_at, added_by) VALUES (?, ?, ?, 1, ?, ?)')
      .bind(email, f.value.name, f.value.role, new Date().toISOString(), me.email).run();
  } catch (e) {
    if (/UNIQUE|PRIMARY KEY|constraint/i.test(String(e && e.message))) {
      return err(409, 'exists', 'This address is already on the team.', { fields: ['email'] });
    }
    throw e;
  }
  return listStaff(env);
}

async function changeStaff(request, env, me, email) {
  email = String(email || '').toLowerCase();
  const r = await readJson(request);
  if (r.error) return r.error;
  const f = staffFields(r.body, true);
  if (f.errors.length) return err(400, 'bad_field', 'Check the highlighted fields.', { fields: f.errors });
  const row = await env.ORDERS.prepare('SELECT email, role, active FROM staff WHERE email = ?').bind(email).first();
  if (!row) return err(404, 'not_found', 'No such person on the team.');
  const v = f.value;
  if (email === me.email && ((v.role && v.role !== 'owner') || v.active === 0)) {
    return err(400, 'self', 'You cannot remove your own Owner access. Ask another Owner.');
  }
  // The person making this request is an active Owner and cannot demote or
  // switch off themselves, so the team always keeps at least one Owner.
  const role = v.role || row.role;
  const active = 'active' in v ? v.active : row.active;
  await env.ORDERS.prepare('UPDATE staff SET name = COALESCE(?, name), role = ?, active = ? WHERE email = ?')
    .bind(v.name || null, role, active, email).run();
  return listStaff(env);
}
