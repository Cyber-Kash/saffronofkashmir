/* The order form's server side (run guide P2-09).

   POST /api/order                 a customer's order, from /order/
   scheduled()                     daily clean-up: old orders, customers and IPs

   The team's side of the same table, /api/admin/*, is worker/console.js.

   Every price is taken from data/site-data.json, bundled into the Worker at
   deploy, never from the browser. Nothing here stores an IP address. */

import site from '../data/site-data.json' with { type: 'json' };
// The India price rule lives once, in templates.js (inrFor), so the India
// store page, the order form estimate and the stored order always agree.
import T from '../assets/admin/templates.js';
import { cleanJourney, network, customerSteps } from './customers.js';
import { mailReady, orderAlert } from './mail.js';

const ORDER_CFG = site.order || {};
const COUNTRY_CODES = (ORDER_CFG.countries || []).map(function (c) { return c.code; });
const MAX_QTY = ORDER_CFG.maxQuantity || 20;
// A cart holds each product once, so its lines can never outnumber the
// products. The cap only stops a hand-made request from sending thousands.
const MAX_LINES = 10;
export const IP_DAYS = 90;
const MAX_BODY = 16 * 1024;

// A to H, J to N, P to Z and 2 to 9: no I, O, 0 or 1 to misread. 32 symbols,
// so a random byte masked to 5 bits picks one without bias.
const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// The shipping and terms pages say we do not sell to the EU or the UK. A
// country typed into "Other" that names one is refused with that reason.
const NO_SHIP = ['united kingdom', 'uk', 'u.k.', 'great britain', 'britain', 'england', 'scotland',
  'wales', 'northern ireland', 'austria', 'belgium', 'bulgaria', 'croatia', 'cyprus', 'czechia',
  'czech republic', 'denmark', 'estonia', 'finland', 'france', 'germany', 'greece', 'hungary',
  'ireland', 'italy', 'latvia', 'lithuania', 'luxembourg', 'malta', 'netherlands',
  'the netherlands', 'holland', 'poland', 'portugal', 'romania', 'slovakia', 'slovenia', 'spain',
  'sweden', 'european union', 'eu'];

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff'
};

export function json(body, status) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: JSON_HEADERS });
}

export function newOrderId(now) {
  const iso = now.toISOString();
  const ymd = iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10);
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  let tail = '';
  for (let i = 0; i < buf.length; i++) tail += ID_CHARS[buf[i] & 31];
  return 'SOK-' + ymd + '-' + tail;
}

// Strip control characters. Single-line fields also lose line breaks.
export function text(v, multiline) {
  if (typeof v !== 'string') return '';
  let s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = multiline ? s.replace(/\r\n?/g, '\n') : s.replace(/[\r\n\t]+/g, ' ');
  return s.trim();
}

function productById(id) {
  return (site.products || []).find(function (p) { return p.id === id; }) || null;
}

export function productName(p) {
  return ((p.baseName || '') + ' ' + (p.size || '')).trim();
}

function round3(n) { return Math.round(n * 1000) / 1000; }

/* An order's lines. Cart orders carry them in `items`; every older order,
   and the team's own orders and imports, is the one line that product,
   quantity and unit_price describe. Everything that shows or counts an
   order's products reads them through here, never the columns directly. */
export function orderLines(o) {
  if (o && typeof o.items === 'string' && o.items) {
    try {
      const a = JSON.parse(o.items);
      if (Array.isArray(a)) {
        const out = a.filter(function (l) {
          return l && typeof l.product === 'string' && Number.isFinite(Number(l.quantity)) && Number.isFinite(Number(l.unit_price));
        }).map(function (l) { return { product: l.product, quantity: Number(l.quantity), unit_price: Number(l.unit_price) }; });
        if (out.length) return out;
      }
    } catch (e) { /* not JSON: read the single line below */ }
  }
  return [{ product: o.product, quantity: o.quantity, unit_price: o.unit_price }];
}

export function orderTotal(o) {
  if (o && typeof o.total === 'number' && Number.isFinite(o.total)) return o.total;
  return round3(orderLines(o).reduce(function (s, l) { return s + l.unit_price * l.quantity; }, 0));
}

// "2 x Royal Mongra 2g, 1 x Collector's Tin 5g"
export function linesText(lines) {
  return lines.map(function (l) {
    const p = productById(l.product);
    return l.quantity + ' x ' + (p ? productName(p) : l.product);
  }).join(', ');
}

// The same price a visitor sees on the site: the sale price while a sale
// runs, the fixed India price where one exists and no sale runs, otherwise
// AED times the INR rate and markup for India, and AED for everyone else.
export function unitPrice(p, country) {
  const b = site.brand || {};
  const onSale = p.sale && typeof p.sale.price === 'number';
  const aed = onSale ? p.sale.price : p.price;
  if (country === 'IN') {
    const inr = T.inrFor(p, b);
    if (inr != null) return { currency: 'INR', amount: inr };
  }
  return { currency: b.baseCurrency || 'AED', amount: aed };
}

export function validateOrder(body) {
  const e = {};
  const v = {};

  // The cart sends items, a list of {product, quantity}. A page opened
  // before the cart sends one product and quantity; it is read as a cart of
  // one, so an order started during a deploy still goes through.
  v.items = [];
  if (Array.isArray(body.items)) {
    const seen = {};
    if (!body.items.length) e.items = 'Your cart is empty. Add a product first.';
    else if (body.items.length > MAX_LINES) e.items = 'Your cart has too many lines. Remove some and try again.';
    else {
      body.items.forEach(function (it) {
        if (e.items) return;
        const p = productById(text(it && it.product));
        const q = Number(it && it.quantity);
        if (!p) { e.items = 'A product in your cart is no longer sold. Remove it to continue.'; return; }
        if (p.status !== 'available') { e.items = productName(p) + ' is not in stock now. Remove it to continue.'; return; }
        if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) { e.items = 'Choose a quantity from 1 to ' + MAX_QTY + ' for ' + productName(p) + '.'; return; }
        if (seen[p.id]) {
          seen[p.id].quantity += q;
          if (seen[p.id].quantity > MAX_QTY) e.items = 'Choose a quantity from 1 to ' + MAX_QTY + ' for ' + productName(p) + '.';
          return;
        }
        seen[p.id] = { p: p, quantity: q };
        v.items.push(seen[p.id]);
      });
    }
  } else {
    const p = productById(text(body.product));
    if (!p || p.status !== 'available') e.product = 'Choose a product that is in stock.';
    const q = Number(body.quantity);
    if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) e.quantity = 'Choose a quantity from 1 to ' + MAX_QTY + '.';
    if (!e.product && !e.quantity) v.items.push({ p: p, quantity: q });
  }

  v.name = text(body.name);
  if (v.name.length < 2 || v.name.length > 100) e.name = 'Enter your full name.';

  let phone = text(body.phone).replace(/[\s().-]/g, '');
  if (phone.indexOf('00') === 0) phone = '+' + phone.slice(2);
  if (!/^\+[1-9][0-9]{7,14}$/.test(phone)) e.phone = 'Enter your mobile number with the country code, for example +971 50 123 4567.';
  v.phone = phone;

  v.contact_pref = text(body.contact_pref);
  if (v.contact_pref !== 'whatsapp' && v.contact_pref !== 'email') {
    e.contact_pref = 'Choose WhatsApp or email.';
  }

  // Required: the invoice goes to this address.
  v.email = text(body.email).toLowerCase();
  if (!v.email) e.email = 'Enter your email address. We send your invoice there.';
  else if (v.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) e.email = 'Enter a valid email address.';

  v.country = text(body.country);
  v.country_other = '';
  if (v.country === 'OTHER') {
    v.country_other = text(body.country_other);
    if (v.country_other.length < 2 || v.country_other.length > 60) {
      e.country_other = 'Enter the country to deliver to.';
    } else if (NO_SHIP.indexOf(v.country_other.toLowerCase()) !== -1) {
      e.country_other = 'We do not ship to the European Union or the United Kingdom.';
    }
  } else if (COUNTRY_CODES.indexOf(v.country) === -1) {
    e.country = 'Choose the country to deliver to.';
  }

  v.city = text(body.city);
  if (v.city.length < 2 || v.city.length > 80) e.city = 'Enter your city.';

  // The address in the parts a courier asks for. The parts are stored as
  // they are, and joined into `address` (one per line) for the console, the
  // customer record and anything older that reads that column. A page
  // opened before the parts existed sends one address box instead; it is
  // taken as it is, so an order started during a deploy still goes through.
  const parts = ['building', 'street', 'area', 'address2'].some(function (k) { return k in body; });
  v.building = text(body.building);
  v.street = text(body.street);
  v.area = text(body.area);
  v.address2 = text(body.address2);
  if (parts) {
    if (v.building.length < 1 || v.building.length > 120) e.building = 'Enter the flat, villa or house number and the building.';
    if (v.street.length < 2 || v.street.length > 120) e.street = 'Enter the street.';
    if (v.area.length < 2 || v.area.length > 120) e.area = 'Enter the area or locality.';
    if (v.address2.length > 200) e.address2 = 'Keep this under 200 characters.';
    v.address = [v.building, v.street, v.area, v.address2].filter(Boolean).join('\n');
  } else {
    v.address = text(body.address, true);
    if (v.address.length < 5 || v.address.length > 500) e.address = 'Enter the full delivery address.';
  }
  // State in India, emirate in the UAE: both needed for delivery there.
  v.region = text(body.region);
  if (v.region.length > 60) e.region = 'Keep this under 60 characters.';
  else if (parts && (v.country === 'IN' || v.country === 'AE') && v.region.length < 2) {
    e.region = v.country === 'IN' ? 'Enter your state.' : 'Enter your emirate.';
  }

  v.postal_code = text(body.postal_code).toUpperCase();
  if (v.country === 'IN') {
    if (!/^[1-9][0-9]{5}$/.test(v.postal_code)) e.postal_code = 'Enter the 6-digit PIN code.';
  } else if (v.postal_code && !/^[A-Z0-9 -]{2,12}$/.test(v.postal_code)) {
    e.postal_code = 'Enter a valid postal code, or leave it empty.';
  }

  v.notes = text(body.notes, true);
  if (v.notes.length > 1000) e.notes = 'Keep notes under 1,000 characters.';

  if (body.consent !== true) e.consent = 'Please accept the privacy policy to continue.';

  function ref(x) {
    const s = text(x);
    return /^[A-Za-z0-9 ()-]{1,40}$/.test(s) ? s : null;
  }
  v.ref_first = ref(body.ref_first);
  v.ref_last = ref(body.ref_last);

  // Optional and unticked by default: offers by email or WhatsApp.
  v.marketing = body.marketing === true ? 1 : 0;
  // The browser's own visit history, only ever sent with this form.
  v.journey = cleanJourney(body.journey);

  return { errors: e, value: v };
}

async function checkTurnstile(token, secret) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const out = await res.json();
    if (!out || out.success !== true) return false;
    if (out.action && out.action !== 'order') return false;
    return true;
  } catch (e) {
    return false;
  }
}

export function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;            // same-origin fetches may omit it; JSON-only bodies block forms
  try { return new URL(origin).host === new URL(request.url).host; } catch (e) { return false; }
}

export async function readJson(request) {
  const type = request.headers.get('Content-Type') || '';
  if (type.indexOf('application/json') === -1) return { error: json({ error: 'send JSON' }, 415) };
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) return { error: json({ error: 'too large' }, 413) };
  const raw = await request.text();
  if (raw.length > MAX_BODY) return { error: json({ error: 'too large' }, 413) };
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return { body: body };
  } catch (e) {
    return { error: json({ error: 'bad JSON' }, 400) };
  }
}

export async function handleOrder(request, env, ctx) {
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!sameOrigin(request)) return json({ error: 'forbidden' }, 403);
  if (!env.ORDERS || !env.TURNSTILE_SECRET) return json({ error: 'not_ready' }, 503);

  const r = await readJson(request);
  if (r.error) return r.error;
  const body = r.body;

  // Honeypot: a field people never see. Anything in it is a bot.
  if (typeof body.website === 'string' && body.website.trim()) return json({ error: 'rejected' }, 400);

  const checked = validateOrder(body);
  if (Object.keys(checked.errors).length) return json({ errors: checked.errors }, 400);

  // Checked after the fields, so a typo does not burn the one-use token.
  if (!(await checkTurnstile(body.turnstile, env.TURNSTILE_SECRET))) return json({ error: 'turnstile' }, 403);

  const v = checked.value;
  // Every line priced here, from the data file, for the delivery country.
  // The country sets one currency for the whole order.
  const lines = v.items.map(function (it) {
    const pr = unitPrice(it.p, v.country);
    return { p: it.p, product: it.p.id, quantity: it.quantity, unit_price: pr.amount, currency: pr.currency };
  });
  const currency = lines[0].currency;
  const total = round3(lines.reduce(function (s, l) { return s + l.unit_price * l.quantity; }, 0));
  const items = JSON.stringify(lines.map(function (l) { return { product: l.product, quantity: l.quantity, unit_price: l.unit_price }; }));
  const now = new Date();
  const stamp = now.toISOString();
  // What Cloudflare knows about the connection that sent the form: kept to
  // check the order is genuine. The IP is blanked after 90 days (purgeOld).
  const net = network(request);
  const journey = v.journey ? JSON.stringify(v.journey) : null;
  let id = null;
  for (let i = 0; i < 5 && !id; i++) {
    const candidate = newOrderId(now);
    try {
      await env.ORDERS.prepare(
        'INSERT INTO orders (id, created_at, status, product, quantity, unit_price, currency, name, phone, email, ' +
        'country, country_other, city, address, postal_code, contact_pref, notes, consent_at, ref_first, ref_last, ' +
        'stage_at, source, ip, net_country, net_region, net_city, net_tz, net_asn, net_org, journey, marketing_optin, ' +
        'building, street, area, address2, region, items, total) ' +
        'VALUES (?, ?, \'new\', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, \'web\', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(candidate, stamp, lines[0].product, lines[0].quantity, lines[0].unit_price, currency, v.name, v.phone,
        v.email || null, v.country, v.country_other || null, v.city, v.address, v.postal_code || null,
        v.contact_pref, v.notes || null, stamp, v.ref_first, v.ref_last, stamp,
        net.ip, net.net_country, net.net_region, net.net_city, net.net_tz, net.net_asn, net.net_org, journey, v.marketing,
        v.building || null, v.street || null, v.area || null, v.address2 || null, v.region || null, items, total).run();
      id = candidate;
    } catch (e) {
      if (!/UNIQUE|PRIMARY KEY|constraint/i.test(String(e && e.message))) {
        return json({ error: 'could not save' }, 500);
      }
    }
  }
  if (!id) return json({ error: 'could not save' }, 500);

  // The customer record. A failure here never loses the order: the console
  // links any order without a customer the next time it loads.
  try {
    await env.ORDERS.batch(customerSteps(env.ORDERS, {
      id: id, created_at: stamp, name: v.name, phone: v.phone, email: v.email || null, country: v.country,
      city: v.city, region: v.region || null, address: v.address, postal_code: v.postal_code || null, source: 'web', marketing_optin: v.marketing
    }, 'order form'));
  } catch (e) { /* linkUnlinked() catches it up */ }

  // The team's email alert runs after the reply, so the customer never
  // waits on it and a mail problem can never lose the order.
  if (ctx && mailReady(env)) {
    const place = v.country === 'OTHER' ? v.country_other
      : ((ORDER_CFG.countries || []).filter(function (c) { return c.code === v.country; })[0] || {}).name || v.country;
    ctx.waitUntil(orderAlert(env, {
      id: id, name: v.name, city: v.city, country: place, items: linesText(lines),
      estimate: moneyFor(currency, total), contact_pref: v.contact_pref
    }));
  }

  return json({
    id: id,
    items: lines.map(function (l) {
      return { product: l.product, name: productName(l.p), quantity: l.quantity, unit_price: l.unit_price, line_total: round3(l.unit_price * l.quantity) };
    }),
    // The first line, as before the cart, for a thank-you page opened before it.
    product: productName(lines[0].p),
    quantity: lines[0].quantity,
    unit_price: lines[0].unit_price,
    currency: currency,
    total: total
  }, 201);
}

function moneyFor(currency, amount) {
  return currency === 'INR'
    ? 'INR ' + Math.round(amount).toLocaleString('en-IN')
    : currency + ' ' + Number(amount).toFixed(currency === 'OMR' ? 3 : 2);
}

// Daily cron. The privacy policy promises deletion after the retention
// period and the IP address after 90 days, so this is the code that keeps
// those promises. One batch, so it is one query against the free plan's limit.
export async function purgeOld(env, now) {
  if (!env.ORDERS) return 0;
  const db = env.ORDERS;
  const years = ORDER_CFG.retentionYears || 3;
  const t = now ? new Date(now).getTime() : Date.now();
  const cut = new Date(t);
  cut.setUTCFullYear(cut.getUTCFullYear() - years);
  const ipCut = new Date(t - IP_DAYS * 24 * 3600 * 1000).toISOString();
  const out = await db.batch([
    db.prepare('DELETE FROM orders WHERE created_at < ?').bind(cut.toISOString()),
    // The timeline goes with its order: nothing about a deleted order is kept.
    db.prepare('DELETE FROM order_events WHERE order_id NOT IN (SELECT id FROM orders)'),
    // The privacy policy promises the IP address goes after 90 days.
    db.prepare('UPDATE orders SET ip = NULL WHERE ip IS NOT NULL AND created_at < ?').bind(ipCut),
    // A customer goes once no orders remain and the last contact is old.
    db.prepare('DELETE FROM customers WHERE last_contact_at < ? AND id NOT IN (SELECT customer_id FROM orders WHERE customer_id IS NOT NULL)').bind(cut.toISOString()),
    db.prepare('DELETE FROM customer_events WHERE customer_id <> 0 AND customer_id NOT IN (SELECT id FROM customers)'),
    db.prepare('DELETE FROM customer_events WHERE customer_id = 0 AND at < ?').bind(cut.toISOString())
  ]);
  return out && out[0] && out[0].meta ? out[0].meta.changes : 0;
}
