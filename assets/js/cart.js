/* Saffron of Kashmir: the cart.

   Loaded on every page while the order form is on, after main.js, with the
   product list the build writes into the page (#sok-catalog, from
   cartCatalog() in templates.js). It keeps the cart in this browser only,
   as product ids and quantities under localStorage "sok_cart": no name,
   price or anything personal. Prices shown here are estimates; the Worker
   prices the order again from the data file when it is sent.

   It runs the "Add to cart" and "Buy now" buttons (data-cart-add,
   data-cart-buy), the header cart (data-cart-open, data-cart-count) and the
   cart panel. The checkout page, assets/js/order.js, uses window.sokCart. */
(function () {
  'use strict';

  var node = document.getElementById('sok-catalog');
  if (!node) return;
  var CAT;
  try { CAT = JSON.parse(node.textContent); } catch (e) { return; }
  if (!CAT || !Array.isArray(CAT.products)) return;

  var KEY = 'sok_cart';
  var MAX = CAT.maxQty || 20;
  var byId = {};
  CAT.products.forEach(function (p) { byId[p.id] = p; });
  var memory = [];          // used when localStorage is blocked (private mode)
  var listeners = [];

  function sellable(id) { return !!(byId[id] && byId[id].status === 'available'); }
  function clampQ(q) { q = parseInt(q, 10); return isNaN(q) || q < 1 ? 1 : Math.min(q, MAX); }

  // Only products still on sale here, once each. A product that went out of
  // stock since it was added is dropped rather than carried to checkout.
  function clean(list) {
    var seen = {}, out = [];
    (Array.isArray(list) ? list : []).forEach(function (l) {
      if (!l || typeof l.id !== 'string' || !sellable(l.id) || seen[l.id]) return;
      seen[l.id] = true;
      out.push({ id: l.id, q: clampQ(l.q) });
    });
    return out;
  }

  function read() {
    try {
      var raw = localStorage.getItem(KEY);
      if (raw == null) return clean(memory);
      var c = JSON.parse(raw);
      return clean(c && c.items);
    } catch (e) { return clean(memory); }
  }

  function write(list) {
    memory = clean(list);
    try {
      if (memory.length) localStorage.setItem(KEY, JSON.stringify({ v: 1, items: memory }));
      else localStorage.removeItem(KEY);
    } catch (e) { /* kept in memory for this page */ }
    changed();
  }

  function changed() { listeners.forEach(function (fn) { try { fn(); } catch (e) { /* one listener must not stop the rest */ } }); }

  function find(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return i;
    return -1;
  }

  function add(id, q) {
    if (!sellable(id)) return false;
    var list = read(), i = find(list, id);
    if (i === -1) list.push({ id: id, q: clampQ(q) });
    else list[i].q = clampQ(list[i].q + clampQ(q));
    write(list);
    return true;
  }
  function setQ(id, q) {
    var list = read(), i = find(list, id);
    if (i === -1) return;
    list[i].q = clampQ(q);
    write(list);
  }
  function remove(id) {
    var list = read(), i = find(list, id);
    if (i === -1) return;
    list.splice(i, 1);
    write(list);
  }
  function count() { return read().reduce(function (s, l) { return s + l.q; }, 0); }

  /* ---- which store, and money ---- */

  // The India store lives under /in/. On pages both stores share (blog,
  // policies, checkout) the visitor's chosen store decides.
  function store() {
    if (/^\/in(\/|$)/.test(location.pathname)) return 'in';
    try { if (localStorage.getItem('sok_store') === 'in') return 'in'; } catch (e) { /* private mode */ }
    return 'intl';
  }

  function fmt(amount, currency) {
    var dec = currency === 'INR' ? 0 : 2;
    // A no-break space, as main.js uses, so "AED 65.00" never wraps.
    var sym = currency === 'INR' ? '\u20b9' : currency + '\u00a0';
    try { return sym + new Intl.NumberFormat('en', { minimumFractionDigits: dec, maximumFractionDigits: dec }).format(amount); }
    catch (e) { return sym + amount; }
  }

  // A price element: rupees as text for India; otherwise an AED figure in
  // data-price, which main.js converts to the currency picked in the header.
  function priceEl(aed, inr, india) {
    var s = document.createElement('span');
    if (india) s.textContent = fmt(inr, 'INR');
    else { s.setAttribute('data-price', String(Math.round(aed * 1000) / 1000)); s.textContent = fmt(aed, 'AED'); }
    return s;
  }

  function checkoutHref() { return '/order/' + (store() === 'in' ? '?ship=IN' : ''); }
  function productsHref() { return store() === 'in' ? '/in/products' : '/products'; }

  /* ---- analytics: product ids, quantities and estimates only ---- */

  function track(id, q) {
    var p = byId[id];
    if (!p) return;
    var india = store() === 'in';
    var price = india ? p.inr : p.aed, currency = india ? 'INR' : 'AED';
    if (typeof window.gtag === 'function') {
      window.gtag('event', 'add_to_cart', { currency: currency, value: price * q,
        items: [{ item_id: id, item_name: p.name, quantity: q, price: price }] });
    }
    if (typeof window.fbq === 'function' && window.sokPixelOn && window.sokPixelOn()) {
      window.fbq('track', 'AddToCart', { content_ids: [id], content_type: 'product', value: price * q, currency: currency });
    }
  }

  /* ---- the header count ---- */

  function paintCount() {
    var n = count();
    document.querySelectorAll('[data-cart-count]').forEach(function (b) {
      b.textContent = String(n);
      b.hidden = n === 0;
    });
    document.querySelectorAll('[data-cart-open]').forEach(function (a) {
      a.setAttribute('aria-label', n ? 'Cart, ' + n + (n === 1 ? ' item' : ' items') : 'Cart, empty');
    });
  }

  /* ---- the panel ---- */

  var panel = null, lastFocus = null, said = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function build() {
    var wrap = el('div', 'cart-drawer');
    wrap.id = 'sok-cart';
    wrap.hidden = true;
    var back = el('div', 'cart-backdrop');
    back.setAttribute('data-cart-close', '');
    var box = el('div', 'cart-panel');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'cart-h');
    box.tabIndex = -1;
    var head = el('div', 'cart-head');
    var h = el('h2', null, 'Your cart');
    h.id = 'cart-h';
    var x = el('button', 'cart-x', '\u00d7');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close cart');
    x.setAttribute('data-cart-close', '');
    head.appendChild(h);
    head.appendChild(x);
    said = el('p', 'cart-said');
    said.setAttribute('role', 'status');
    var lines = el('ul', 'cart-lines');
    var empty = el('div', 'cart-empty');
    empty.appendChild(el('p', null, 'Your cart is empty.'));
    var see = el('a', 'btn btn-outline', 'See the saffron');
    see.href = productsHref();
    empty.appendChild(see);
    var foot = el('div', 'cart-foot');
    var sub = el('div', 'cart-sub');
    sub.appendChild(el('span', null, 'Items'));
    sub.appendChild(el('strong', 'cart-total'));
    var note = el('p', 'cart-note', 'Delivery is confirmed by our team. Nothing is charged now: we contact you first on WhatsApp or email.');
    var go = el('a', 'btn btn-primary cart-go', 'Checkout');
    go.href = checkoutHref();
    var more = el('button', 'cart-more', 'Continue shopping');
    more.type = 'button';
    more.setAttribute('data-cart-close', '');
    foot.appendChild(sub);
    foot.appendChild(note);
    foot.appendChild(go);
    foot.appendChild(more);
    box.appendChild(head);
    box.appendChild(said);
    box.appendChild(lines);
    box.appendChild(empty);
    box.appendChild(foot);
    wrap.appendChild(back);
    wrap.appendChild(box);
    document.body.appendChild(wrap);
    return wrap;
  }

  // One line with its picture, price, quantity stepper and remove button.
  // The checkout summary uses the same rows, so both show the cart alike.
  function lineRow(l, india) {
    var p = byId[l.id];
    var li = el('li', 'cart-line');
    li.setAttribute('data-line', l.id);
    var img = el('img');
    img.src = p.img;
    img.alt = '';
    img.width = 56;
    img.height = 56;
    img.loading = 'lazy';
    var mid = el('div', 'cart-mid');
    mid.appendChild(el('span', 'cart-name', p.name));
    var each = el('span', 'cart-each');
    each.appendChild(priceEl(p.aed, p.inr, india));
    each.appendChild(document.createTextNode(' each'));
    mid.appendChild(each);
    var qty = el('div', 'qty qty-sm');
    var minus = el('button', 'qty-step', '\u2212');
    minus.type = 'button';
    minus.setAttribute('data-line-step', '-1');
    minus.setAttribute('aria-label', 'One less ' + p.name);
    minus.disabled = l.q <= 1;
    var n = el('span', 'qty-n', String(l.q));
    n.setAttribute('aria-label', 'Quantity ' + l.q);
    var plus = el('button', 'qty-step', '+');
    plus.type = 'button';
    plus.setAttribute('data-line-step', '1');
    plus.setAttribute('aria-label', 'One more ' + p.name);
    plus.disabled = l.q >= MAX;
    qty.appendChild(minus);
    qty.appendChild(n);
    qty.appendChild(plus);
    mid.appendChild(qty);
    var right = el('div', 'cart-right');
    right.appendChild(priceEl(p.aed * l.q, p.inr * l.q, india));
    var rm = el('button', 'cart-rm', 'Remove');
    rm.type = 'button';
    rm.setAttribute('data-line-remove', '');
    rm.setAttribute('aria-label', 'Remove ' + p.name);
    right.appendChild(rm);
    li.appendChild(img);
    li.appendChild(mid);
    li.appendChild(right);
    return li;
  }

  function totals(list, india) {
    return list.reduce(function (s, l) {
      var p = byId[l.id];
      s.aed += p.aed * l.q;
      s.inr += p.inr * l.q;
      return s;
    }, { aed: 0, inr: 0 });
  }

  function paintPanel() {
    if (!panel) return;
    var list = read(), india = store() === 'in';
    var ul = panel.querySelector('.cart-lines');
    while (ul.firstChild) ul.removeChild(ul.firstChild);
    list.forEach(function (l) { ul.appendChild(lineRow(l, india)); });
    panel.querySelector('.cart-empty').hidden = list.length > 0;
    panel.querySelector('.cart-foot').hidden = list.length === 0;
    var t = totals(list, india), tot = panel.querySelector('.cart-total');
    while (tot.firstChild) tot.removeChild(tot.firstChild);
    tot.appendChild(priceEl(t.aed, t.inr, india));
    if (!india && window.sokReprice) window.sokReprice();
  }

  function focusables() {
    return Array.prototype.slice.call(panel.querySelectorAll('a[href], button:not([disabled])')).filter(function (n) { return n.offsetParent !== null; });
  }

  function open(message) {
    // The checkout lists the cart already: go to it rather than open a panel over it.
    if (/^\/order\/?$/.test(location.pathname)) {
      var sum = document.getElementById('co-summary');
      if (sum) { sum.scrollIntoView({ block: 'start' }); sum.focus({ preventScroll: true }); }
      return;
    }
    if (!panel) panel = build();
    lastFocus = document.activeElement;
    said.textContent = message || '';
    said.hidden = !message;
    paintPanel();
    panel.hidden = false;
    document.documentElement.classList.add('cart-open');
    var box = panel.querySelector('.cart-panel');
    var go = panel.querySelector('.cart-go');
    (message && go && go.offsetParent !== null ? go : box).focus();
  }

  function close() {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    document.documentElement.classList.remove('cart-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  /* ---- buttons ---- */

  function qtyFor(btn) {
    var box = btn.closest('.buy-box');
    var qbox = box && box.querySelector('[data-qty]');
    var input = qbox && qbox.querySelector('[data-qty-input]');
    return input && !qbox.hidden ? clampQ(input.value) : 1;
  }

  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    var a;
    if ((a = t.closest('[data-cart-add]'))) {
      ev.preventDefault();
      var id = a.getAttribute('data-cart-add'), q = qtyFor(a);
      if (add(id, q)) { track(id, q); open('Added ' + q + ' x ' + byId[id].name + '.'); }
      return;
    }
    if ((a = t.closest('[data-cart-buy]'))) {
      ev.preventDefault();
      var bid = a.getAttribute('data-cart-buy'), bq = qtyFor(a);
      if (add(bid, bq)) track(bid, bq);
      location.href = checkoutHref();
      return;
    }
    if ((a = t.closest('[data-cart-open]'))) { ev.preventDefault(); open(''); return; }
    if (t.closest('[data-cart-close]')) { close(); return; }
    if ((a = t.closest('[data-qty-step]'))) {
      var input = a.closest('[data-qty]').querySelector('[data-qty-input]');
      input.value = clampQ(clampQ(input.value) + parseInt(a.getAttribute('data-qty-step'), 10) || 1);
      return;
    }
    var row = t.closest('[data-line]');
    if (row) {
      var lid = row.getAttribute('data-line');
      if ((a = t.closest('[data-line-step]'))) {
        var cur = read()[find(read(), lid)];
        if (cur) setQ(lid, cur.q + parseInt(a.getAttribute('data-line-step'), 10));
      } else if (t.closest('[data-line-remove]')) remove(lid);
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (!panel || panel.hidden) return;
    if (ev.key === 'Escape') { close(); return; }
    if (ev.key !== 'Tab') return;
    var f = focusables();
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (ev.shiftKey && (document.activeElement === first || document.activeElement === panel.querySelector('.cart-panel'))) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
  });

  // The quantity box on product pages: typed numbers stay in range.
  document.addEventListener('change', function (ev) {
    if (ev.target && ev.target.matches && ev.target.matches('[data-qty-input]')) ev.target.value = clampQ(ev.target.value);
  });
  document.querySelectorAll('[data-qty]').forEach(function (q) { q.hidden = false; });

  // Another tab changed the cart.
  window.addEventListener('storage', function (ev) { if (ev.key === KEY) changed(); });

  listeners.push(paintCount, paintPanel);
  paintCount();

  window.sokCart = {
    lines: read,
    product: function (id) { return byId[id] || null; },
    sellable: sellable,
    add: add,
    set: setQ,
    remove: remove,
    clear: function () { write([]); },
    count: count,
    max: MAX,
    store: store,
    fmt: fmt,
    priceEl: priceEl,
    lineRow: lineRow,
    totals: totals,
    productsHref: productsHref,
    onChange: function (fn) { listeners.push(fn); },
    open: open,
    close: close
  };
})();
