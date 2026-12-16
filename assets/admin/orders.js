/* The team's order list at /admin/orders/ (run guide P2-09).

   Reads GET /api/admin/orders and sets a status with
   POST /api/admin/orders/<id>. Both sit behind Cloudflare Access and the
   Worker checks the Access token again. Builds every node with textContent,
   never innerHTML, because every value here was typed by a customer. */
(function () {
  'use strict';

  var list = document.getElementById('list');
  var msg = document.getElementById('msg');
  var filter = document.getElementById('filter');
  var state = { orders: [], products: {}, statuses: [] };

  function say(text, isErr) {
    msg.textContent = text;
    msg.className = isErr ? 'err' : '';
  }

  function node(tag, attrs, text) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text != null) n.textContent = text;
    return n;
  }

  function when(iso) {
    try {
      return new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dubai' }) + ' GST';
    } catch (e) { return iso; }
  }

  function money(amount, currency) {
    var dec = currency === 'INR' ? 0 : 2;
    try { return currency + ' ' + Number(amount).toLocaleString('en', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
    catch (e) { return currency + ' ' + amount; }
  }

  function row(dl, label, value, href) {
    if (value == null || value === '') return;
    dl.appendChild(node('dt', null, label));
    var dd = node('dd');
    if (href) dd.appendChild(node('a', { href: href, target: '_blank', rel: 'noopener' }, value));
    else dd.textContent = value;
    dl.appendChild(dd);
  }

  function card(o) {
    var c = node('article', { 'class': 'order' + (o.status === 'new' ? ' st-new' : '') });
    var head = node('div', { 'class': 'order-head' });
    var left = node('div');
    left.appendChild(node('div', { 'class': 'oid' }, o.id));
    left.appendChild(node('div', { 'class': 'when' }, when(o.created_at)));
    head.appendChild(left);

    var right = node('div', { 'class': 'bar' });
    var label = node('label', { 'for': 'st-' + o.id }, 'Status');
    var sel = node('select', { id: 'st-' + o.id });
    state.statuses.forEach(function (s) {
      var opt = node('option', { value: s }, s.charAt(0).toUpperCase() + s.slice(1));
      if (s === o.status) opt.selected = true;
      sel.appendChild(opt);
    });
    var saved = node('span', { 'class': 'saved', 'aria-live': 'polite' });
    sel.addEventListener('change', function () { setStatus(o, sel, saved, c); });
    right.appendChild(label);
    right.appendChild(sel);
    right.appendChild(saved);
    head.appendChild(right);
    c.appendChild(head);

    var dl = node('dl');
    var name = state.products[o.product] || o.product;
    row(dl, 'Product', o.quantity + ' x ' + name);
    row(dl, 'Estimate', money(o.unit_price * o.quantity, o.currency) + ' (' + money(o.unit_price, o.currency) + ' each), plus delivery');
    row(dl, 'Name', o.name);
    row(dl, 'Mobile', o.phone, 'https://wa.me/' + String(o.phone).replace(/[^0-9]/g, ''));
    row(dl, 'Email', o.email, o.email ? 'mailto:' + o.email : null);
    row(dl, 'Contact by', o.contact_pref === 'email' ? 'Email' : 'WhatsApp');
    row(dl, 'Country', o.country === 'OTHER' ? (o.country_other || 'Other') : o.country);
    row(dl, 'City', o.city);
    row(dl, 'Address', o.address);
    row(dl, 'PIN or postal code', o.postal_code);
    row(dl, 'Notes', o.notes);
    row(dl, 'Ref', [o.ref_first, o.ref_last ? 'last ' + o.ref_last : ''].filter(Boolean).join(', '));
    if (o.updated_at) row(dl, 'Status changed', when(o.updated_at));
    c.appendChild(dl);
    return c;
  }

  function render() {
    list.textContent = '';
    var f = filter.value;
    var shown = state.orders.filter(function (o) { return !f || o.status === f; });
    shown.forEach(function (o) { list.appendChild(card(o)); });
    var fresh = state.orders.filter(function (o) { return o.status === 'new'; }).length;
    say(shown.length + ' shown of ' + state.orders.length + '. ' + fresh + ' new.');
  }

  function load() {
    say('Loading orders...');
    fetch('/api/admin/orders', { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(function (r) {
        if (r.status === 403) throw new Error('Not signed in, or this account is not allowed. Reload the page to sign in again.');
        if (r.status === 503) throw new Error('The order store is not connected yet.');
        if (!r.ok) throw new Error('Could not load orders (' + r.status + ').');
        return r.json();
      })
      .then(function (d) {
        state.orders = d.orders || [];
        state.products = d.products || {};
        state.statuses = d.statuses || ['new', 'contacted', 'confirmed', 'shipped', 'cancelled'];
        render();
      })
      .catch(function (e) { say(e.message, true); });
  }

  function setStatus(o, sel, saved, c) {
    var before = o.status, next = sel.value;
    saved.textContent = 'Saving...';
    sel.disabled = true;
    fetch('/api/admin/orders/' + encodeURIComponent(o.id), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ status: next })
    }).then(function (r) {
      if (!r.ok) throw new Error('Not saved (' + r.status + ')');
      o.status = next;
      o.updated_at = new Date().toISOString();
      c.className = 'order' + (next === 'new' ? ' st-new' : '');
      saved.textContent = 'Saved';
      setTimeout(function () { saved.textContent = ''; }, 2500);
    }).catch(function (e) {
      sel.value = before;
      saved.textContent = e.message;
    }).then(function () { sel.disabled = false; });
  }

  filter.addEventListener('change', render);
  document.getElementById('refresh').addEventListener('click', load);
  load();
})();
