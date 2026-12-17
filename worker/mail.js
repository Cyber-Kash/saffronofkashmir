/* Email through Zoho ZeptoMail, for the team's new-order alerts.

   Off until the owner sets the Worker secret ZEPTOMAIL_TOKEN (the "Send Mail
   Token" from ZeptoMail: Mail Agents, SMTP/API). Nothing here ever throws:
   an alert that cannot be sent is recorded on the order and never stops or
   slows the order itself, which runs in ctx.waitUntil after the reply.

   ZEPTOMAIL_HOST (wrangler.jsonc vars) is the API host for the data centre
   the account was created in. ZeptoMail became Zoho CPaaS in 2026 and its
   dashboard now gives cpaas.zoho.<dc>; the older api.zeptomail.<dc> hosts
   are still accepted. Nothing else is, so a mistyped or hostile value can
   never send order details anywhere else.

   What goes in the email is kept small on purpose: an email sits in
   mailboxes for as long as people keep it, past the order's retention and
   the 90 days we keep an IP address. So it carries the order ID, the item,
   the estimate and the customer's first name and city, and links to the
   console for the rest. No phone number, email address, street address or
   IP address. */

const HOSTS = /^(api\.zeptomail|cpaas\.zoho)\.(com|eu|in|com\.au|jp|com\.cn|ca|sa)$/;
const FROM = { address: 'orders@saffronofkashmir.com', name: 'Saffron of Kashmir orders' };
const CONSOLE = 'https://saffronofkashmir.com/admin/orders/';
const TIMEOUT_MS = 8000;

export function mailReady(env) {
  return !!(mailKey(env) && HOSTS.test(mailHost(env)));
}

// The dashboard's Copy button may give the key with its "Zoho-enczapikey"
// prefix or without it; either pasted value works.
function mailKey(env) {
  return String((env && env.ZEPTOMAIL_TOKEN) || '').trim().replace(/^zoho-enczapikey(\s+|$)/i, '').trim();
}

function mailHost(env) {
  return String((env && env.ZEPTOMAIL_HOST) || 'cpaas.zoho.com').trim().toLowerCase();
}

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// One line, no control characters: subjects and names go into headers.
function oneLine(s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
}

/* Sends one email. Returns { ok, status } and never throws. One retry, after
   a short pause, for a network error or a 5xx; a 4xx is our mistake or a key
   problem and a retry would not change it. */
export async function sendMail(env, msg) {
  if (!mailReady(env)) return { ok: false, status: 'off' };
  const to = (msg.to || []).filter(function (r) { return r && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(r.address); });
  if (!to.length) return { ok: false, status: 'no recipients' };
  const body = JSON.stringify({
    from: FROM,
    to: to.map(function (r) { return { email_address: { address: r.address, name: oneLine(r.name, 80) || undefined } }; }),
    subject: oneLine(msg.subject, 200),
    htmlbody: msg.html,
    textbody: msg.text,
    track_clicks: false,
    track_opens: false
  });
  let last = 'error';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(function (r) { setTimeout(r, 1500); });
    const ctl = new AbortController();
    const timer = setTimeout(function () { ctl.abort(); }, TIMEOUT_MS);
    try {
      const res = await fetch('https://' + mailHost(env) + '/v1.1/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Zoho-enczapikey ' + mailKey(env) },
        body: body,
        signal: ctl.signal
      });
      if (res.ok) return { ok: true, status: res.status, sent: to.length };
      last = res.status;
      if (res.status < 500) break;
    } catch (e) {
      last = e && e.name === 'AbortError' ? 'timeout' : 'network';
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: last };
}

function firstName(name) {
  return oneLine(name, 100).split(' ')[0] || 'A customer';
}

export function alertMessage(o) {
  // A cart order passes its lines as one string; an older caller passes one
  // product and quantity.
  const item = o.items ? String(o.items) : o.quantity + ' x ' + o.product;
  const many = !!o.items && String(o.items).indexOf(', ') !== -1;
  const place = [o.city, o.country].filter(Boolean).join(', ');
  const link = CONSOLE + '?order=' + encodeURIComponent(o.id);
  const who = firstName(o.name) + (place ? ', ' + place : '');
  const subject = 'New order ' + o.id + ': ' + item + (o.city ? ' (' + o.city + ')' : '');
  const lines = [
    ['Order', o.id],
    [many ? 'Items' : 'Item', item],
    ['Estimate', o.estimate + ' plus delivery'],
    ['Customer', who],
    ['Contact by', o.contact_pref === 'email' ? 'Email' : 'WhatsApp']
  ];
  const text = 'New order on the website.\n\n' +
    lines.map(function (l) { return l[0] + ': ' + oneLine(l[1], 600); }).join('\n') +
    '\n\nOpen it in the console:\n' + link + '\n\nThe form promises the customer a reply within 24 hours.\n';
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2933;line-height:1.5">' +
    '<p style="margin:0 0 12px"><strong>New order on the website.</strong></p>' +
    '<table cellpadding="4" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px">' +
    lines.map(function (l) {
      return '<tr><td style="color:#6b7280;padding-right:16px">' + esc(l[0]) + '</td><td>' + esc(oneLine(l[1], 600)) + '</td></tr>';
    }).join('') + '</table>' +
    '<p style="margin:0 0 16px"><a href="' + esc(link) + '" style="background:#6B1A2A;color:#ffffff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">Open the order</a></p>' +
    '<p style="margin:0;color:#6b7280;font-size:13px">The form promises the customer a reply within 24 hours.</p></div>';
  return { subject: subject, text: text, html: html };
}

/* The new-order alert, to every active person on the Team page. The result
   goes on the order (alert_at, alert_status) so the console can show an
   alert that failed instead of nobody noticing. */
export async function orderAlert(env, o) {
  let status;
  try {
    if (!mailReady(env)) return;
    const res = await env.ORDERS.prepare('SELECT email, name FROM staff WHERE active = 1 ORDER BY role, name').all();
    const to = (res.results || []).map(function (r) { return { address: r.email, name: r.name }; });
    const sent = await sendMail(env, Object.assign({ to: to }, alertMessage(o)));
    // Counts the addresses that went out, not the rows read: a malformed
    // address on the Team page is dropped by sendMail and must not be counted.
    status = sent.ok ? 'sent:' + sent.sent : 'failed:' + sent.status;
  } catch (e) {
    status = 'failed:error';
  }
  try {
    await env.ORDERS.prepare('UPDATE orders SET alert_at = ?, alert_status = ? WHERE id = ?')
      .bind(new Date().toISOString(), status, o.id).run();
  } catch (e) { /* the alert went or failed; recording it is best effort */ }
}

export function testMessage(me) {
  const text = 'This is a test of the new-order alerts.\n\nIf you can read this, alerts work: every active person on the Team page gets one email for each website order.\n\nConsole: ' + CONSOLE + '\n';
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2933;line-height:1.5">' +
    '<p><strong>This is a test of the new-order alerts.</strong></p>' +
    '<p>If you can read this, alerts work: every active person on the Team page gets one email for each website order.</p>' +
    '<p><a href="' + esc(CONSOLE) + '">Open the console</a></p></div>';
  return { to: [{ address: me.email, name: me.name }], subject: 'Test alert from the Saffron of Kashmir console', text: text, html: html };
}
