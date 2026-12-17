/* Customers, trust score, staff orders, import, analytics, export.

   Console release 2. Called from console.js after its staff and role checks,
   so every function here can assume an active staff row in `me`.

   Free plan limits shape this file: a Worker invocation may run 50 D1
   queries, but a batch counts as one, and a statement may bind at most 100
   values. So writes go out as one batch per request, and the import arrives
   from the console in chunks of 50 rows. */

import site from '../data/site-data.json' with { type: 'json' };
import { json, text, readJson, productName, unitPrice, newOrderId, orderLines, orderTotal } from './orders.js';

const DIAL = { IN: '91', AE: '971', SA: '966', QA: '974', OM: '968', KW: '965', BH: '973' };
const CHANNELS = ['web', 'whatsapp', 'phone', 'instagram', 'other'];
const ORDER_CHANNELS = ['whatsapp', 'phone', 'instagram'];
const IMPORT_STAGES = ['new', 'contacted', 'confirmed', 'delivered', 'cancelled'];
const COUNTRY_RE = /^[A-Z]{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const IMPORT_CHUNK = 50;
const LINK_BATCH = 40;

// Network providers that are servers, VPNs or privacy relays rather than a
// home or mobile line. Apple's iCloud Private Relay leaves through Akamai,
// Cloudflare and Fastly, so genuine iPhone users can match: the score only
// lowers, never refuses, and says why.
const HOSTING_RE = /amazon|aws|google cloud|google llc|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|vultr|m247|datacamp|choopa|leaseweb|contabo|oracle|alibaba|tencent|cloudflare|fastly|hosting|server|vpn|proxy|zenlayer|colocation/i;

function err(status, code, message, extra) {
  return json(Object.assign({ error: code, message: message }, extra || {}), status);
}

// Digits with the country code, or null. "+91 70066 03060", "0091 7006603060"
// and "7006603060" with country IN all give 917006603060. A UAE number written
// locally, 050 123 4567, gives 971501234567.
export function normPhone(raw, country) {
  let d = String(raw || '').replace(/[^0-9+]/g, '');
  const plus = d.charAt(0) === '+';
  d = d.replace(/\+/g, '');
  if (!plus) {
    if (d.indexOf('00') === 0) d = d.slice(2);
    else {
      const c = String(country || '').toUpperCase();
      const cc = DIAL[c];
      if (d.charAt(0) === '0') d = d.slice(1);
      if (c === 'IN' && d.length === 10) d = '91' + d;
      else if (cc && c !== 'IN' && d.length >= 7 && d.length <= 9) d = cc + d;
    }
  }
  return /^[1-9][0-9]{7,14}$/.test(d) ? d : null;
}

// The visit history a browser sends with the order form, cut down to the
// fields and sizes we expect. Anything else is dropped, not stored.
export function cleanJourney(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const iso = function (v) { return typeof v === 'string' && v.length <= 30 && /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(v) ? v : null; };
  const int = function (v, max) { return Number.isInteger(v) && v >= 0 && v <= max ? v : null; };
  const out = { v: 1, first: iso(j.first), last: iso(j.last), visits: int(j.visits, 100000), pages: int(j.pages, 1000000), products: {} };
  if (j.products && typeof j.products === 'object' && !Array.isArray(j.products)) {
    Object.keys(j.products).slice(0, 30).forEach(function (k) {
      const n = int(j.products[k], 100000);
      if (/^[a-z0-9-]{1,60}$/.test(k) && n) out.products[k] = n;
    });
  }
  out.landing = typeof j.landing === 'string' && /^\/[A-Za-z0-9/._-]{0,119}$/.test(j.landing) ? j.landing : null;
  out.device = ['phone', 'tablet', 'desktop'].indexOf(j.device) !== -1 ? j.device : null;
  out.lang = typeof j.lang === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(j.lang) ? j.lang : null;
  if (!out.first && !out.visits) return null;
  return out;
}

export function network(request) {
  const cf = request.cf || {};
  const s = function (v, n) { return typeof v === 'string' && v ? v.slice(0, n) : null; };
  return {
    ip: s(request.headers.get('CF-Connecting-IP'), 64),
    net_country: s(cf.country, 2),
    net_region: s(cf.region, 80),
    net_city: s(cf.city, 80),
    net_tz: s(cf.timezone, 60),
    net_asn: Number.isInteger(cf.asn) ? cf.asn : null,
    net_org: s(cf.asOrganization, 120)
  };
}

// One customer per phone. Insert, or merge into the existing row: the
// earliest first contact wins, the latest contact moves forward, gaps are
// filled, a newer address replaces an older one, and a name or email that
// staff typed is never overwritten. A "yes" to offers always wins; a "no"
// only replaces "unknown". One statement, so it can ride in any batch.
export function upsertCustomer(db, c) {
  return db.prepare(
    'INSERT INTO customers (phone, name, email, country, city, address, postal_code, first_contact_at, first_channel, ' +
    'last_contact_at, marketing, marketing_at, marketing_source, created_at, region) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(phone) DO UPDATE SET ' +
    'name = CASE WHEN customers.staff_edited = 1 OR customers.name <> \'\' THEN customers.name ELSE excluded.name END, ' +
    'email = CASE WHEN customers.staff_edited = 1 THEN customers.email ELSE COALESCE(customers.email, excluded.email) END, ' +
    'country = CASE WHEN excluded.country IS NOT NULL AND (customers.country IS NULL OR excluded.last_contact_at >= customers.last_contact_at) THEN excluded.country ELSE customers.country END, ' +
    'city = CASE WHEN COALESCE(excluded.city, \'\') <> \'\' AND (COALESCE(customers.city, \'\') = \'\' OR excluded.last_contact_at >= customers.last_contact_at) THEN excluded.city ELSE customers.city END, ' +
    'region = CASE WHEN COALESCE(excluded.region, \'\') <> \'\' AND (COALESCE(customers.region, \'\') = \'\' OR excluded.last_contact_at >= customers.last_contact_at) THEN excluded.region ELSE customers.region END, ' +
    'address = CASE WHEN COALESCE(excluded.address, \'\') <> \'\' AND (COALESCE(customers.address, \'\') = \'\' OR excluded.last_contact_at >= customers.last_contact_at) THEN excluded.address ELSE customers.address END, ' +
    'postal_code = CASE WHEN COALESCE(excluded.postal_code, \'\') <> \'\' AND (COALESCE(customers.postal_code, \'\') = \'\' OR excluded.last_contact_at >= customers.last_contact_at) THEN excluded.postal_code ELSE customers.postal_code END, ' +
    'first_channel = CASE WHEN excluded.first_contact_at < customers.first_contact_at THEN excluded.first_channel ELSE customers.first_channel END, ' +
    'first_contact_at = MIN(customers.first_contact_at, excluded.first_contact_at), ' +
    'last_contact_at = MAX(customers.last_contact_at, excluded.last_contact_at), ' +
    'marketing_at = CASE WHEN excluded.marketing = \'yes\' AND customers.marketing <> \'yes\' THEN excluded.marketing_at ' +
    '  WHEN excluded.marketing = \'no\' AND customers.marketing = \'unknown\' THEN excluded.marketing_at ELSE customers.marketing_at END, ' +
    'marketing_source = CASE WHEN excluded.marketing = \'yes\' AND customers.marketing <> \'yes\' THEN excluded.marketing_source ' +
    '  WHEN excluded.marketing = \'no\' AND customers.marketing = \'unknown\' THEN excluded.marketing_source ELSE customers.marketing_source END, ' +
    'marketing = CASE WHEN excluded.marketing = \'yes\' THEN \'yes\' WHEN customers.marketing = \'unknown\' THEN excluded.marketing ELSE customers.marketing END, ' +
    'updated_at = excluded.created_at, version = customers.version + 1'
  ).bind(c.phone, c.name || '', c.email || null, c.country || null, c.city || null, c.address || null, c.postal_code || null,
    c.at, c.channel, c.at, c.marketing || 'unknown', c.marketing && c.marketing !== 'unknown' ? c.at : null,
    c.marketing && c.marketing !== 'unknown' ? (c.marketing_source || null) : null, c.now || new Date().toISOString(), c.region || null);
}

function linkOrder(db, orderId, phone) {
  return db.prepare('UPDATE orders SET customer_id = (SELECT id FROM customers WHERE phone = ?) WHERE id = ?').bind(phone, orderId);
}

function customerEvent(db, phone, at, actor, kind, detail) {
  return db.prepare('INSERT INTO customer_events (customer_id, at, actor, kind, detail) SELECT id, ?, ?, ?, ? FROM customers WHERE phone = ?')
    .bind(at, actor, kind, JSON.stringify(detail), phone);
}

function orderChannel(source) { return source === 'test' ? 'web' : source; }

// The customer statements for one order, from the order row itself. Used by
// the order form, by staff orders and by the catch-up below.
export function customerSteps(db, o, actor) {
  const phone = normPhone(o.phone, o.country);
  if (!phone) return [];
  const at = o.created_at;
  const yes = o.marketing_optin === 1;
  const steps = [
    upsertCustomer(db, { phone: phone, name: o.name, email: o.email, country: o.country === 'OTHER' ? null : o.country,
      city: o.city, region: o.region, address: o.address, postal_code: o.postal_code, at: at, channel: orderChannel(o.source || 'web'),
      marketing: yes ? 'yes' : 'unknown', marketing_source: 'order form', now: new Date().toISOString() }),
    linkOrder(db, o.id, phone)
  ];
  if (yes) steps.push(customerEvent(db, phone, at, actor, 'marketing', { to: 'yes', source: 'order form', order: o.id }));
  return steps;
}

// Orders saved before migration 003 was live, or whose customer step failed,
// get their customer the next time the console loads. Two queries at most.
export async function linkUnlinked(env) {
  const db = env.ORDERS;
  const res = await db.prepare('SELECT id, created_at, name, phone, email, country, city, region, address, postal_code, source, marketing_optin ' +
    'FROM orders WHERE customer_id IS NULL ORDER BY created_at LIMIT ?').bind(LINK_BATCH).all();
  const rows = res.results || [];
  const steps = [];
  rows.forEach(function (o) { customerSteps(db, o, 'system').forEach(function (s) { steps.push(s); }); });
  if (steps.length) await db.batch(steps);
  return rows.length;
}

/* ---------- trust score ---------- */

const HOUR = 3600 * 1000, DAY = 24 * HOUR;

function parseJourney(o) {
  if (!o.journey) return null;
  if (typeof o.journey === 'object') return o.journey;
  try { return JSON.parse(o.journey); } catch (e) { return null; }
}

// Rules from the plan doc, applied to one order and what we know of the same
// customer's other orders. Worked out on every read, never stored, so a rule
// change applies to every order at once.
export function trustScore(o, ctx) {
  let s = 50;
  const r = [];
  function add(n, why) { s += n; r.push({ points: n, text: why }); }
  if (ctx.delivered > 0) add(25, 'Has a delivered order before');
  if (ctx.cancelled > 0) add(-15, 'Has a cancelled or returned order before');
  if (ctx.recentDup) add(-10, 'Another order from the same phone or IP address in the hour before');
  const j = parseJourney(o);
  if (!j) {
    r.push({ points: 0, text: o.source === 'web' ? 'No visit history: private browsing, cookies declined or Global Privacy Control' : 'Taken by staff, so no visit history' });
  } else {
    if (j.visits >= 2) add(10, 'Visited ' + j.visits + ' times before ordering');
    const t = Date.parse(o.created_at), f = j.first ? Date.parse(j.first) : NaN;
    if (t - f >= DAY) add(5, 'First visit ' + Math.floor((t - f) / DAY) + ' days before ordering');
    if (j.products && orderLines(o).some(function (l) { return j.products[l.product]; })) add(5, 'Opened the page of the product ordered');
  }
  const ship = o.country === 'OTHER' ? null : o.country;
  if (o.net_country && ship) {
    if (o.net_country === ship) add(10, 'Network country matches the delivery country');
    else add(-10, 'Network in ' + o.net_country + ', delivery to ' + ship);
  }
  if (o.net_org && HOSTING_RE.test(o.net_org)) add(-10, 'Network is ' + o.net_org + ': a server, VPN or privacy relay (iCloud Private Relay shows this too)');
  const dial = ship && DIAL[ship];
  const digits = normPhone(o.phone, o.country);
  if (dial && digits && digits.indexOf(dial) === 0) add(5, 'Phone country code matches the delivery country');
  if (o.email) add(5, 'Email address given');
  s = Math.max(0, Math.min(100, s));
  return { score: s, level: s >= 70 ? 'high' : s >= 40 ? 'medium' : 'low', reasons: r };
}

// Score a list of orders against each other: history is matched by phone
// number, so it works before an order is linked to its customer.
export function scoreOrders(orders) {
  const byPhone = {}, byIp = {};
  orders.forEach(function (o) {
    const p = normPhone(o.phone, o.country) || ('id:' + o.id);
    o._phone = p;
    (byPhone[p] = byPhone[p] || []).push(o);
    if (o.ip) (byIp[o.ip] = byIp[o.ip] || []).push(o);
  });
  orders.forEach(function (o) {
    const others = byPhone[o._phone].filter(function (x) { return x.id !== o.id; });
    const t = Date.parse(o.created_at);
    const near = function (x) { const u = Date.parse(x.created_at); return x.id !== o.id && u <= t && t - u <= HOUR; };
    o.trust = trustScore(o, {
      delivered: others.filter(function (x) { return x.status === 'delivered'; }).length,
      cancelled: others.filter(function (x) { return x.status === 'cancelled' || x.status === 'returned'; }).length,
      recentDup: others.some(near) || (o.ip ? byIp[o.ip].some(near) : false)
    });
    delete o._phone;
  });
  return orders;
}

// What each role may see of an order. Only the Owner sees the IP address.
export function present(o, role) {
  const out = Object.assign({}, o);
  out.journey = parseJourney(o);
  // Every order as lines and a total, cart or not, so the console never
  // has to know which kind it is.
  out.lines = orderLines(o);
  out.total = orderTotal(o);
  delete out.items;
  if (role !== 'owner') delete out.ip;
  return out;
}

/* ---------- customers ---------- */

const CUSTOMER_SELECT =
  'SELECT c.*, COUNT(o.id) AS orders, ' +
  'SUM(CASE WHEN o.currency = \'AED\' AND o.status NOT IN (\'cancelled\', \'returned\') THEN COALESCE(o.total, o.unit_price * o.quantity) ELSE 0 END) AS value_aed, ' +
  'SUM(CASE WHEN o.currency = \'INR\' AND o.status NOT IN (\'cancelled\', \'returned\') THEN COALESCE(o.total, o.unit_price * o.quantity) ELSE 0 END) AS value_inr, ' +
  'SUM(CASE WHEN o.status IN (\'new\', \'contacted\', \'confirmed\', \'packed\', \'on_hold\') THEN 1 ELSE 0 END) AS open_orders, ' +
  'SUM(CASE WHEN o.status = \'delivered\' THEN 1 ELSE 0 END) AS delivered, ' +
  'MAX(o.created_at) AS last_order ' +
  'FROM customers c LEFT JOIN orders o ON o.customer_id = c.id ';

export async function listCustomers(env) {
  await linkUnlinked(env);
  const res = await env.ORDERS.prepare(CUSTOMER_SELECT + 'GROUP BY c.id ORDER BY c.last_contact_at DESC LIMIT 2000').all();
  return json({ customers: res.results || [], channels: CHANNELS });
}

async function staffNames(env) {
  const res = await env.ORDERS.prepare('SELECT email, name FROM staff').all();
  const out = {};
  (res.results || []).forEach(function (r) { out[r.email] = r.name; });
  return out;
}

async function customerDetail(env, id, role) {
  const db = env.ORDERS;
  const c = await db.prepare(CUSTOMER_SELECT + 'WHERE c.id = ? GROUP BY c.id').bind(id).first();
  if (!c || c.id == null) return null;
  const o = await db.prepare('SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC').bind(id).all();
  const e = await db.prepare('SELECT id, at, actor, kind, detail FROM customer_events WHERE customer_id = ? ORDER BY id').bind(id).all();
  const orders = scoreOrders(o.results || []).map(function (x) { return present(x, role); });
  const events = (e.results || []).map(function (x) {
    let d = {};
    try { d = JSON.parse(x.detail); } catch (z) { d = { text: String(x.detail) }; }
    return { id: x.id, at: x.at, actor: x.actor, kind: x.kind, detail: d };
  });
  return { customer: c, orders: orders, events: events, names: await staffNames(env) };
}

export async function getCustomer(env, id, me) {
  const d = await customerDetail(env, id, me.role);
  if (!d) return err(404, 'not_found', 'No such customer.');
  return json(d);
}

export async function changeCustomer(request, env, me, id) {
  const r = await readJson(request);
  if (r.error) return r.error;
  const b = r.body;
  const db = env.ORDERS;
  const c = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first();
  if (!c) return err(404, 'not_found', 'No such customer.');
  if (b.version !== c.version) return err(409, 'stale', 'Someone else changed this customer. Showing the latest.');
  const next = {}, bad = [], changes = {};
  ['name', 'email', 'city', 'region', 'address', 'postal_code', 'country'].forEach(function (k) {
    if (!(k in b)) return;
    const v = k === 'address' ? text(b[k], true) : text(b[k]);
    if (k === 'name' && (v.length < 2 || v.length > 100)) bad.push(k);
    if (k === 'email' && v && (!EMAIL_RE.test(v) || v.length > 254)) bad.push(k);
    if (k === 'country' && v && !COUNTRY_RE.test(v)) bad.push(k);
    if ((k === 'city' && v.length > 80) || (k === 'region' && v.length > 60) || (k === 'address' && v.length > 500) || (k === 'postal_code' && v.length > 12)) bad.push(k);
    const val = k === 'email' ? (v.toLowerCase() || null) : (v || null);
    if ((c[k] || null) !== val) { next[k] = val; changes[k] = { from: c[k] || null, to: val }; }
  });
  let marketing = null;
  if ('marketing' in b) {
    if (['yes', 'no'].indexOf(b.marketing) === -1) bad.push('marketing');
    else if (b.marketing !== c.marketing) marketing = b.marketing;
  }
  const how = text(b.marketing_note).slice(0, 200);
  if (marketing && !how) bad.push('marketing_note');
  if (bad.length) return err(400, 'bad_field', 'Check the highlighted fields.', { fields: bad });
  if (!Object.keys(next).length && !marketing) return getCustomer(env, id, me);

  const now = new Date().toISOString();
  const sets = [], vals = [];
  Object.keys(next).forEach(function (k) { sets.push(k + ' = ?'); vals.push(next[k]); });
  if (next.name !== undefined || next.email !== undefined) sets.push('staff_edited = 1');
  if (marketing) { sets.push('marketing = ?', 'marketing_at = ?', 'marketing_source = ?'); vals.push(marketing, now, 'staff: ' + how); }
  sets.push('updated_at = ?', 'version = version + 1');
  vals.push(now, id, c.version);
  const steps = [];
  if (Object.keys(changes).length) {
    steps.push(db.prepare('INSERT INTO customer_events (customer_id, at, actor, kind, detail) SELECT ?, ?, ?, \'edit\', ? WHERE EXISTS (SELECT 1 FROM customers WHERE id = ? AND version = ?)')
      .bind(id, now, me.email, JSON.stringify(changes), id, c.version));
  }
  if (marketing) {
    steps.push(db.prepare('INSERT INTO customer_events (customer_id, at, actor, kind, detail) SELECT ?, ?, ?, \'marketing\', ? WHERE EXISTS (SELECT 1 FROM customers WHERE id = ? AND version = ?)')
      .bind(id, now, me.email, JSON.stringify({ from: c.marketing, to: marketing, source: how }), id, c.version));
  }
  steps.push(db.prepare('UPDATE customers SET ' + sets.join(', ') + ' WHERE id = ? AND version = ?').bind(...vals));
  const out = await db.batch(steps);
  const last = out[out.length - 1];
  if (!last || !last.meta || !last.meta.changes) return err(409, 'stale', 'Someone else changed this customer. Showing the latest.');
  return getCustomer(env, id, me);
}

export async function addCustomerNote(request, env, me, id) {
  const r = await readJson(request);
  if (r.error) return r.error;
  const t = text(r.body.text, true);
  if (!t) return err(400, 'missing', 'Write the note first.', { fields: ['text'] });
  if (t.length > 1000) return err(400, 'bad_field', 'Keep notes under 1,000 characters.', { fields: ['text'] });
  const out = await env.ORDERS.prepare('INSERT INTO customer_events (customer_id, at, actor, kind, detail) SELECT id, ?, ?, \'note\', ? FROM customers WHERE id = ?')
    .bind(new Date().toISOString(), me.email, JSON.stringify({ text: t }), id).run();
  if (!out || !out.meta || !out.meta.changes) return err(404, 'not_found', 'No such customer.');
  return getCustomer(env, id, me);
}

/* ---------- staff orders and import ---------- */

function productFor(key) {
  const k = String(key || '').trim().toLowerCase();
  if (!k) return null;
  return (site.products || []).find(function (p) {
    return p.id === k || productName(p).toLowerCase() === k || String(p.name || '').toLowerCase() === k;
  }) || null;
}

// Checks one customer-and-maybe-order row, from the New order form or the
// import file. Returns { value, problems }; problems name the column.
export function checkRow(row, opts) {
  const p = [], v = {};
  const get = function (k) { return text(row[k] == null ? '' : String(row[k]), k === 'address' || k === 'notes'); };
  v.name = get('name');
  if (v.name.length < 2 || v.name.length > 100) p.push(['name', 'Name is missing or too long']);
  v.country = get('country').toUpperCase();
  if (!COUNTRY_RE.test(v.country)) p.push(['country', 'Use a two-letter country code such as AE or IN']);
  v.phone = normPhone(get('phone'), v.country);
  if (!v.phone) p.push(['phone', 'Not a phone number we can read. Add the country code']);
  v.email = get('email').toLowerCase();
  if (v.email && (!EMAIL_RE.test(v.email) || v.email.length > 254)) p.push(['email', 'Not a valid email address']);
  v.city = get('city'); v.address = get('address'); v.postal_code = get('postal_code').toUpperCase();
  v.region = get('region');
  if (v.city.length > 80) p.push(['city', 'City is too long']);
  if (v.region.length > 60) p.push(['region', 'State or emirate is too long']);
  if (v.address.length > 500) p.push(['address', 'Address is too long']);
  if (v.postal_code.length > 12) p.push(['postal_code', 'Postal code is too long']);
  v.notes = get('notes');
  if (v.notes.length > 1000) p.push(['notes', 'Notes are too long']);
  v.channel = (get('channel') || opts.defaultChannel || 'whatsapp').toLowerCase();
  if (CHANNELS.indexOf(v.channel) === -1 || v.channel === 'web') p.push(['channel', 'Use whatsapp, phone, instagram or other']);
  const today = new Date().toISOString().slice(0, 10);
  function day(k) {
    const s = get(k);
    if (!s) return null;
    if (!DAY_RE.test(s) || isNaN(Date.parse(s + 'T00:00:00Z')) || s > today || s < '2015-01-01') { p.push([k, 'Use a past date written as YYYY-MM-DD']); return null; }
    return s;
  }
  v.first_contact = day('first_contact_date');
  const m = get('marketing').toLowerCase();
  v.marketing = m === 'yes' ? 'yes' : m === 'no' ? 'no' : 'unknown';
  if (m && v.marketing === 'unknown' && m !== 'unknown') p.push(['marketing', 'Use yes, no or leave it blank']);

  const prodKey = get('product');
  if (prodKey) {
    v.product = productFor(prodKey);
    if (!v.product) p.push(['product', 'No product with this id or name']);
    const q = get('quantity') ? Number(get('quantity')) : 1;
    if (!Number.isInteger(q) || q < 1 || q > 100) p.push(['quantity', 'Quantity must be a whole number from 1 to 100']);
    v.quantity = q;
    v.stage = (get('stage') || 'new').toLowerCase();
    const stages = opts.stages || IMPORT_STAGES;
    if (stages.indexOf(v.stage) === -1) p.push(['stage', 'Use ' + stages.join(', ')]);
    if (ORDER_CHANNELS.indexOf(v.channel) === -1) p.push(['channel', 'Orders need whatsapp, phone or instagram']);
    v.order_date = day('order_date');
    const priceTxt = get('unit_price'), cur = get('currency').toUpperCase();
    if (priceTxt) {
      const n = Number(priceTxt);
      if (!(n > 0 && n < 1000000)) p.push(['unit_price', 'Price must be a positive number']);
      if (cur !== 'AED' && cur !== 'INR') p.push(['currency', 'Use AED or INR with a price']);
      v.price = { amount: n, currency: cur };
    } else if (v.product) {
      v.price = unitPrice(v.product, v.country);
    }
  }
  return { value: v, problems: p };
}

function orderInsert(db, id, v, at, stamp, source, importKey) {
  const delivered = v.stage === 'delivered';
  return db.prepare(
    'INSERT INTO orders (id, created_at, status, product, quantity, unit_price, currency, name, phone, email, country, country_other, ' +
    'city, address, postal_code, contact_pref, notes, consent_at, stage_at, source, payment_status, import_key, customer_id, region) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, \'whatsapp\', ?, ?, ?, ?, ?, ?, (SELECT id FROM customers WHERE phone = ?), ?) ' +
    'ON CONFLICT(import_key) DO NOTHING'
  ).bind(id, at, v.stage, v.product.id, v.quantity, v.price.amount, v.price.currency, v.name, '+' + v.phone,
    v.email || null, v.country, v.city || '', v.address || '', v.postal_code || null, v.notes || null, stamp,
    at, source, delivered ? 'paid' : 'unpaid', importKey, v.phone, v.region || null);
}

// POST /api/admin/orders: an order taken on WhatsApp, phone or Instagram.
export async function staffOrder(request, env, me) {
  const r = await readJson(request);
  if (r.error) return r.error;
  const chk = checkRow(r.body, { defaultChannel: 'whatsapp', stages: ['new', 'contacted'] });
  const v = chk.value;
  if (!v.product && !chk.problems.some(function (x) { return x[0] === 'product'; })) chk.problems.push(['product', 'Choose a product']);
  if (chk.problems.length) {
    return err(400, 'bad_field', chk.problems[0][1], { fields: chk.problems.map(function (x) { return x[0]; }), problems: chk.problems });
  }
  const db = env.ORDERS;
  const now = new Date().toISOString();
  const at = v.order_date && v.order_date < now.slice(0, 10) ? v.order_date + 'T12:00:00.000Z' : now;
  const steps = [
    upsertCustomer(db, { phone: v.phone, name: v.name, email: v.email, country: v.country, city: v.city, region: v.region, address: v.address,
      postal_code: v.postal_code, at: v.first_contact && v.first_contact + 'T12:00:00.000Z' < at ? v.first_contact + 'T12:00:00.000Z' : at,
      channel: v.channel, marketing: v.marketing, marketing_source: 'staff: ' + me.email, now: now }),
    db.prepare('UPDATE customers SET last_contact_at = MAX(last_contact_at, ?) WHERE phone = ?').bind(at, v.phone)
  ];
  const id = newOrderId(new Date(at));
  steps.push(orderInsert(db, id, v, at, now, v.channel, null));
  if (v.stage === 'contacted') {
    steps.push(db.prepare('INSERT INTO order_events (order_id, at, actor, kind, detail) SELECT ?, ?, ?, \'stage\', ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?)')
      .bind(id, now, me.email, JSON.stringify({ from: 'new', to: 'contacted' }), id));
  }
  const out = await db.batch(steps);
  const made = out[2];
  if (!made || !made.meta || !made.meta.changes) return err(500, 'not_saved', 'The order was not saved. Try again.');
  const row = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
  return json({ order: row ? present(scoreOrders([row])[0], me.role) : null }, 201);
}

// POST /api/admin/import: up to 50 rows per call. dry_run checks every row
// against the database and reports what would happen; a real run writes all
// valid rows of the chunk in one batch. Owner only.
export async function importRows(request, env, me) {
  const r = await readJson(request);
  if (r.error) return r.error;
  const rows = r.body.rows, dry = r.body.dry_run !== false, batchId = text(r.body.batch).slice(0, 40) || 'import';
  if (!Array.isArray(rows) || !rows.length) return err(400, 'missing', 'No rows to import.');
  if (rows.length > IMPORT_CHUNK) return err(400, 'too_many', 'Send at most ' + IMPORT_CHUNK + ' rows per request.');
  const db = env.ORDERS;
  const checked = rows.map(function (row, i) {
    const c = checkRow(row || {}, { defaultChannel: 'whatsapp' });
    c.row = Number.isInteger(row && row._row) ? row._row : i + 1;
    return c;
  });
  const phones = Array.from(new Set(checked.map(function (c) { return c.value.phone; }).filter(Boolean)));
  const known = {};
  if (phones.length) {
    const q = await db.prepare('SELECT phone FROM customers WHERE phone IN (' + phones.map(function () { return '?'; }).join(',') + ')').bind(...phones).all();
    (q.results || []).forEach(function (x) { known[x.phone] = true; });
  }
  const keys = [];
  checked.forEach(function (c) {
    const v = c.value;
    if (!c.problems.length && v.product) {
      c.key = ('imp:' + v.phone + ':' + v.product.id + ':' + (v.order_date || 'undated')).slice(0, 120);
      keys.push(c.key);
    }
  });
  const existing = {};
  if (keys.length) {
    const q = await db.prepare('SELECT import_key FROM orders WHERE import_key IN (' + keys.map(function () { return '?'; }).join(',') + ')').bind(...keys).all();
    (q.results || []).forEach(function (x) { existing[x.import_key] = true; });
  }
  const seen = {};
  const report = checked.map(function (c) {
    const v = c.value;
    const out = { row: c.row, name: v.name, phone: v.phone, problems: c.problems.map(function (x) { return { column: x[0], message: x[1] }; }) };
    if (c.problems.length) { out.action = 'skip'; return out; }
    out.customer = known[v.phone] || seen[v.phone] ? 'merge' : 'new';
    seen[v.phone] = true;
    out.order = !v.product ? 'none' : existing[c.key] ? 'already imported' : 'new';
    out.action = 'import';
    return out;
  });
  const summary = {
    rows: report.length,
    customers_new: report.filter(function (x) { return x.customer === 'new'; }).length,
    customers_merged: report.filter(function (x) { return x.customer === 'merge'; }).length,
    orders_new: report.filter(function (x) { return x.order === 'new'; }).length,
    orders_already: report.filter(function (x) { return x.order === 'already imported'; }).length,
    problems: report.filter(function (x) { return x.action === 'skip'; }).length
  };
  if (dry) return json({ dry_run: true, summary: summary, rows: report });

  const now = new Date().toISOString();
  const steps = [];
  checked.forEach(function (c) {
    if (c.problems.length) return;
    const v = c.value;
    const today = now.slice(0, 10);
    const orderAt = v.product ? (v.order_date && v.order_date < today ? v.order_date + 'T12:00:00.000Z' : now) : null;
    const firstAt = v.first_contact ? v.first_contact + 'T12:00:00.000Z' : (orderAt || now);
    const contactAt = orderAt && orderAt > firstAt ? orderAt : firstAt;
    steps.push(upsertCustomer(db, { phone: v.phone, name: v.name, email: v.email, country: v.country, city: v.city, region: v.region, address: v.address,
      postal_code: v.postal_code, at: firstAt < contactAt ? firstAt : contactAt, channel: v.channel, marketing: v.marketing,
      marketing_source: 'import ' + batchId, now: now }));
    steps.push(db.prepare('UPDATE customers SET last_contact_at = MAX(last_contact_at, ?) WHERE phone = ?').bind(contactAt, v.phone));
    steps.push(customerEvent(db, v.phone, now, me.email, 'import', { batch: batchId, row: c.row, notes: v.notes || null }));
    if (v.product && !existing[c.key]) steps.push(orderInsert(db, newOrderId(new Date(orderAt)), v, orderAt, now, v.channel, c.key));
  });
  if (steps.length) await db.batch(steps);
  summary.written = true;
  return json({ dry_run: false, summary: summary, rows: report });
}

/* ---------- analytics ---------- */

function weekStart(iso) {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}
function median(a) {
  if (!a.length) return null;
  const s = a.slice().sort(function (x, y) { return x - y; });
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const SOURCE_NAMES = { IG: 'Instagram', FB: 'Facebook', TT: 'TikTok', PN: 'Pinterest', LI: 'LinkedIn', YT: 'YouTube', TH: 'Threads', GO: 'Google', SE: 'Other search', DR: 'Direct', RF: 'Other sites' };

export function sourceOf(o) {
  if (o.source && o.source !== 'web' && o.source !== 'test') return o.source === 'whatsapp' ? 'WhatsApp' : o.source === 'instagram' ? 'Instagram (staff)' : 'Phone';
  const code = String(o.ref_first || '').split('-')[0];
  return SOURCE_NAMES[code] || 'Website, source not recorded';
}

// One row per product: the orders that included it, the units, and the
// value of its own lines, so a cart of two tins counts once for each.
function productGroups(orders, names, viewed) {
  const m = {};
  orders.forEach(function (o) {
    const live = o.status !== 'cancelled' && o.status !== 'returned';
    const counted = {};
    orderLines(o).forEach(function (l) {
      const key = names[l.product] || l.product || 'Unknown';
      const g = m[key] = m[key] || { key: key, id: l.product, orders: 0, units: 0, aed: 0, inr: 0 };
      if (!counted[key]) { g.orders += 1; counted[key] = true; }
      g.units += l.quantity;
      if (live) { if (o.currency === 'INR') g.inr += l.unit_price * l.quantity; else g.aed += l.unit_price * l.quantity; }
    });
  });
  return Object.keys(m).map(function (k) {
    const g = m[k];
    g.viewed_by_buyers = viewed[g.id] || 0;
    delete g.id;
    return g;
  }).sort(function (a, b) { return b.orders - a.orders; });
}

export async function analytics(env, now) {
  await linkUnlinked(env);
  const db = env.ORDERS;
  const since = new Date((now || Date.now()) - 365 * DAY).toISOString();
  const res = await db.prepare('SELECT * FROM orders WHERE created_at >= ? AND source <> \'test\' ORDER BY created_at').bind(since).all();
  const orders = scoreOrders(res.results || []);
  const cust = await db.prepare('SELECT COUNT(*) AS n, SUM(CASE WHEN marketing = \'yes\' THEN 1 ELSE 0 END) AS yes FROM customers').first();
  const live = orders.filter(function (o) { return o.status !== 'cancelled' && o.status !== 'returned'; });
  const value = orderTotal;

  // Last 12 weeks, oldest first, India and international apart.
  const weeks = [];
  const start = new Date(weekStart(new Date(now || Date.now()).toISOString()));
  for (let i = 11; i >= 0; i--) {
    const d = new Date(start); d.setUTCDate(d.getUTCDate() - 7 * i);
    weeks.push({ week: d.toISOString().slice(0, 10), india: 0, intl: 0 });
  }
  const wi = {}; weeks.forEach(function (w, i) { wi[w.week] = i; });
  orders.forEach(function (o) {
    const k = wi[weekStart(o.created_at)];
    if (k !== undefined) weeks[k][o.currency === 'INR' ? 'india' : 'intl'] += 1;
  });

  function group(list, keyFn) {
    const m = {};
    list.forEach(function (o) {
      const k = keyFn(o) || 'Unknown';
      const g = m[k] = m[k] || { key: k, orders: 0, aed: 0, inr: 0 };
      g.orders += 1;
      if (o.status !== 'cancelled' && o.status !== 'returned') { if (o.currency === 'INR') g.inr += value(o); else g.aed += value(o); }
    });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return b.orders - a.orders; });
  }
  const names = {};
  (site.products || []).forEach(function (p) { names[p.id] = productName(p); });

  // New versus repeat: an order is a repeat when the same customer ordered before.
  const firstOrder = {};
  let repeat = 0;
  orders.forEach(function (o) {
    const k = o.customer_id || o.phone;
    if (firstOrder[k]) repeat += 1; else firstOrder[k] = o.created_at;
  });

  const web = orders.filter(function (o) { return o.source === 'web'; });
  const withJ = web.map(function (o) { return { o: o, j: parseJourney(o) }; }).filter(function (x) { return x.j; });
  const viewed = {};
  withJ.forEach(function (x) { Object.keys(x.j.products || {}).forEach(function (p) { viewed[p] = (viewed[p] || 0) + 1; }); });

  const contacted = [];
  // Hours from New to the first move out of New, from the timeline.
  const ev = await db.prepare('SELECT order_id, MIN(at) AS at FROM order_events WHERE kind = \'stage\' AND detail LIKE \'%"from":"new"%\' AND at >= ? GROUP BY order_id').bind(since).all();
  const firstMove = {};
  (ev.results || []).forEach(function (e) { firstMove[e.order_id] = e.at; });
  orders.forEach(function (o) {
    if (firstMove[o.id] && o.source === 'web') contacted.push((Date.parse(firstMove[o.id]) - Date.parse(o.created_at)) / HOUR);
  });

  const levels = { high: { orders: 0, cancelled: 0 }, medium: { orders: 0, cancelled: 0 }, low: { orders: 0, cancelled: 0 } };
  orders.forEach(function (o) {
    const l = levels[o.trust.level];
    l.orders += 1;
    if (o.status === 'cancelled' || o.status === 'returned') l.cancelled += 1;
  });
  const funnel = {};
  orders.forEach(function (o) { funnel[o.status] = (funnel[o.status] || 0) + 1; });

  return json({
    since: since,
    totals: {
      orders: orders.length,
      value_aed: live.filter(function (o) { return o.currency !== 'INR'; }).reduce(function (s, o) { return s + value(o); }, 0),
      value_inr: live.filter(function (o) { return o.currency === 'INR'; }).reduce(function (s, o) { return s + value(o); }, 0),
      customers: cust ? cust.n : 0,
      marketing_yes: cust ? (cust.yes || 0) : 0,
      repeat_orders: repeat,
      web_orders: web.length,
      web_with_history: withJ.length
    },
    weeks: weeks,
    sources: group(orders, sourceOf),
    countries: group(orders, function (o) { return o.country === 'OTHER' ? (o.country_other || 'Other') : o.country; }),
    products: productGroups(orders, names, viewed),
    visits_before_order: median(withJ.map(function (x) { return x.j.visits || 1; })),
    days_first_visit_to_order: median(withJ.filter(function (x) { return x.j.first; }).map(function (x) { return Math.max(0, (Date.parse(x.o.created_at) - Date.parse(x.j.first)) / DAY); })),
    hours_to_contact: median(contacted),
    contact_within_24h: contacted.length ? contacted.filter(function (h) { return h <= 24; }).length / contacted.length : null,
    funnel: funnel,
    trust: levels
  });
}

/* ---------- export ---------- */

function csvCell(v) {
  const s = v == null ? '' : String(v);
  // A leading = or @, or a + or - followed by anything but digits, makes a
  // spreadsheet run the cell as a formula. A phone number like +971... is safe.
  const safe = /^[=@\t\r]/.test(s) || /^[+-](?![0-9 ]*$)/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

// GET /api/admin/export/customers?marketing=yes. Owner only. Each export is
// written to the console-wide timeline (customer_id 0) with its size.
export async function exportCustomers(env, me, url) {
  const only = url.searchParams.get('marketing') === 'yes';
  const db = env.ORDERS;
  const res = await db.prepare(CUSTOMER_SELECT + (only ? 'WHERE c.marketing = \'yes\' ' : '') + 'GROUP BY c.id ORDER BY c.first_contact_at').all();
  const rows = res.results || [];
  const cols = ['name', 'phone', 'email', 'country', 'region', 'city', 'first_contact_at', 'first_channel', 'orders', 'last_order', 'marketing', 'marketing_at', 'marketing_source'];
  const lines = [cols.join(',')].concat(rows.map(function (c) {
    return cols.map(function (k) { return csvCell(k === 'phone' ? '+' + c.phone : c[k]); }).join(',');
  }));
  await db.prepare('INSERT INTO customer_events (customer_id, at, actor, kind, detail) VALUES (0, ?, ?, \'export\', ?)')
    .bind(new Date().toISOString(), me.email, JSON.stringify({ rows: rows.length, filter: only ? 'marketing yes' : 'all' })).run();
  return new Response(lines.join('\r\n') + '\r\n', {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="saffron-customers' + (only ? '-offers-yes' : '') + '.csv"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
