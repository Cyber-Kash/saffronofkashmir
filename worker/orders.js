/* The order form's server side (run guide P2-09).

   POST /api/order                 a customer's order, from /order/
   GET  /api/admin/orders          the team's list, newest first (Access only)
   POST /api/admin/orders/<id>     set an order's status (Access only)
   scheduled()                     monthly deletion of orders past retention

   Every price is taken from data/site-data.json, bundled into the Worker at
   deploy, never from the browser. Nothing here stores an IP address. */

import site from '../data/site-data.json' with { type: 'json' };

export const STATUSES = ['new', 'contacted', 'confirmed', 'shipped', 'cancelled'];

const ORDER_CFG = site.order || {};
const COUNTRY_CODES = (ORDER_CFG.countries || []).map(function (c) { return c.code; });
const MAX_QTY = ORDER_CFG.maxQuantity || 20;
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
function text(v, multiline) {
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

// The same price a visitor sees on the site: the sale price while a sale
// runs, the fixed India price where one exists and no sale runs, otherwise
// AED times the INR rate and markup for India, and AED for everyone else.
export function unitPrice(p, country) {
  const b = site.brand || {};
  const onSale = p.sale && typeof p.sale.price === 'number';
  const aed = onSale ? p.sale.price : p.price;
  if (country === 'IN') {
    if (!onSale && typeof p.inrPrice === 'number' && p.inrPrice > 0) return { currency: 'INR', amount: p.inrPrice };
    const c = b.currencies && b.currencies.INR;
    if (c) {
      const f = Math.pow(10, c.decimals || 0);
      return { currency: 'INR', amount: Math.round(aed * c.rate * (1 + (c.markup || 0) / 100) * f) / f };
    }
  }
  return { currency: b.baseCurrency || 'AED', amount: aed };
}

export function validateOrder(body) {
  const e = {};
  const v = {};

  const p = productById(text(body.product));
  if (!p || p.status !== 'available') e.product = 'Choose a product that is in stock.';
  else v.product = p;

  const q = Number(body.quantity);
  if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) e.quantity = 'Choose a quantity from 1 to ' + MAX_QTY + '.';
  else v.quantity = q;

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

  v.email = text(body.email).toLowerCase();
  if (v.email) {
    if (v.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) e.email = 'Enter a valid email address.';
  } else if (v.contact_pref === 'email') {
    e.email = 'Enter your email address, or choose WhatsApp.';
  }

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

  v.address = text(body.address, true);
  if (v.address.length < 5 || v.address.length > 500) e.address = 'Enter the full delivery address.';

  v.postal_code = text(body.postal_code).toUpperCase();
  if (v.country === 'IN') {
    if (!/^[1-9][0-9]{5}$/.test(v.postal_code)) e.postal_code = 'Enter the 6-digit PIN code.';
  } else if (v.postal_code && !/^[A-Z0-9 -]{2,12}$/.test(v.postal_code)) {
    e.postal_code = 'Enter a valid postal code, or leave it empty.';
  }

  v.notes = text(body.notes, true);
  if (v.notes.length > 1000) e.notes = 'Keep notes under 1,000 characters.';

  if (body.consent !== true) e.consent = 'Tick the box to agree to the privacy policy.';

  function ref(x) {
    const s = text(x);
    return /^[A-Za-z0-9 ()-]{1,40}$/.test(s) ? s : null;
  }
  v.ref_first = ref(body.ref_first);
  v.ref_last = ref(body.ref_last);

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

function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;            // same-origin fetches may omit it; JSON-only bodies block forms
  try { return new URL(origin).host === new URL(request.url).host; } catch (e) { return false; }
}

async function readJson(request) {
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

export async function handleOrder(request, env) {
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
  const price = unitPrice(v.product, v.country);
  const now = new Date();
  const stamp = now.toISOString();
  let id = null;
  for (let i = 0; i < 5 && !id; i++) {
    const candidate = newOrderId(now);
    try {
      await env.ORDERS.prepare(
        'INSERT INTO orders (id, created_at, status, product, quantity, unit_price, currency, name, phone, email, ' +
        'country, country_other, city, address, postal_code, contact_pref, notes, consent_at, ref_first, ref_last) ' +
        'VALUES (?, ?, \'new\', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(candidate, stamp, v.product.id, v.quantity, price.amount, price.currency, v.name, v.phone,
        v.email || null, v.country, v.country_other || null, v.city, v.address, v.postal_code || null,
        v.contact_pref, v.notes || null, stamp, v.ref_first, v.ref_last).run();
      id = candidate;
    } catch (e) {
      if (!/UNIQUE|PRIMARY KEY|constraint/i.test(String(e && e.message))) {
        return json({ error: 'could not save' }, 500);
      }
    }
  }
  if (!id) return json({ error: 'could not save' }, 500);

  return json({
    id: id,
    product: productName(v.product),
    quantity: v.quantity,
    currency: price.currency,
    unit_price: price.amount,
    total: Math.round(price.amount * v.quantity * 1000) / 1000
  }, 201);
}

export async function listOrders(request, env) {
  if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
  if (!env.ORDERS) return json({ error: 'not_ready' }, 503);
  const url = new URL(request.url);
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '200', 10) || 200, 1), 500);
  const res = await env.ORDERS.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT ?').bind(limit).all();
  const names = {};
  (site.products || []).forEach(function (p) { names[p.id] = productName(p); });
  return json({ orders: res.results || [], products: names, statuses: STATUSES });
}

export async function setStatus(request, env, id) {
  if (request.method !== 'POST' && request.method !== 'PATCH') return json({ error: 'method not allowed' }, 405);
  if (!sameOrigin(request)) return json({ error: 'forbidden' }, 403);
  if (!env.ORDERS) return json({ error: 'not_ready' }, 503);
  if (!/^SOK-\d{6}-[A-HJ-NP-Z2-9]{4}$/.test(id)) return json({ error: 'not found' }, 404);
  const r = await readJson(request);
  if (r.error) return r.error;
  const status = r.body.status;
  if (STATUSES.indexOf(status) === -1) return json({ error: 'unknown status' }, 400);
  const out = await env.ORDERS.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
    .bind(status, new Date().toISOString(), id).run();
  const changed = out && out.meta ? out.meta.changes : 0;
  if (!changed) return json({ error: 'not found' }, 404);
  return json({ id: id, status: status });
}

// Monthly cron. The privacy policy promises deletion after the retention
// period, so this is the code that keeps that promise.
export async function purgeOld(env, now) {
  if (!env.ORDERS) return 0;
  const years = ORDER_CFG.retentionYears || 3;
  const cut = new Date(now || Date.now());
  cut.setUTCFullYear(cut.getUTCFullYear() - years);
  const out = await env.ORDERS.prepare('DELETE FROM orders WHERE created_at < ?').bind(cut.toISOString()).run();
  return out && out.meta ? out.meta.changes : 0;
}
