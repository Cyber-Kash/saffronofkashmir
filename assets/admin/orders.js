/* The operations console at /admin/orders/.

   Talks only to /api/admin/* (worker/console.js), which decides every
   permission. This file hides buttons a role cannot use, but hiding is a
   convenience, never the check. Every node is built with textContent and
   createElement, never innerHTML, because most values here were typed by
   customers. Runs under a strict content security policy: no inline
   script, no inline style attributes, no third-party code. */
(function () {
  'use strict';

  var STAGE = { new: 'New', contacted: 'Contacted', confirmed: 'Confirmed', packed: 'Packed', shipped: 'Shipped',
    delivered: 'Delivered', on_hold: 'On hold', cancelled: 'Cancelled', returned: 'Returned' };
  var BOARD = ['new', 'contacted', 'confirmed', 'packed', 'shipped', 'delivered', 'on_hold'];
  var MAIN = ['new', 'contacted', 'confirmed', 'packed', 'shipped', 'delivered'];
  var PRE_SHIP = ['new', 'contacted', 'confirmed', 'packed'];
  var CLOSED = ['cancelled', 'returned'];
  var NEXT = { new: 'contacted', contacted: 'confirmed', confirmed: 'packed', packed: 'shipped', shipped: 'delivered' };
  var PAY = { unpaid: 'Unpaid', paid: 'Paid', refunded: 'Refunded', cod: 'Cash on delivery' };
  var METHOD = { bank: 'Bank transfer', upi: 'UPI', card: 'Card or payment link', cash: 'Cash', cod: 'Cash on delivery', other: 'Other' };
  var FIELD = { payment_method: 'Payment method', payment_status: 'Payment', courier: 'Courier', tracking: 'Tracking number', reason: 'Reason' };
  var TRUST = { high: 'High', medium: 'Medium', low: 'Low' };
  var POLL_MS = 60 * 1000;
  var DELIVERED_DAYS = 30;

  var S = {
    me: null, orders: [], products: {}, late: { newHours: 24, shippedDaysIndia: 5, shippedDaysOther: 8 },
    view: 'board', q: '', mobileStage: 'new', open: null, openEvents: [], names: {}, seen: null,
    sound: false, unseen: 0, timer: null,
    customers: [], custLoaded: false, openCust: null, custOrders: [], custEvents: []
  };

  /* ---------- small helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function h(tag, attrs) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), v);
      else if (k === 'stage') n.style.setProperty('--c', 'var(--s-' + v + ')');
      else n.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(n, arguments[i]);
    return n;
  }
  function add(n, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(n, x); }); return; }
    n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

  var toastTimer = null;
  function toast(text, isErr) {
    var t = $('toast');
    t.textContent = text;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isErr ? 6000 : 3000);
  }

  function when(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' }) + ' GST';
    } catch (e) { return iso; }
  }
  function day(iso) {
    try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Dubai' }); }
    catch (e) { return iso || ''; }
  }
  function ago(iso) {
    var ms = Date.now() - new Date(iso).getTime();
    if (!(ms >= 0)) return '';
    var m = Math.floor(ms / 60000);
    if (m < 60) return Math.max(m, 1) + 'm';
    var hr = Math.floor(m / 60);
    if (hr < 48) return hr + 'h';
    return Math.floor(hr / 24) + 'd';
  }
  function money(amount, currency) {
    var dec = currency === 'INR' ? 0 : 2;
    var n = Number(amount);
    try { return currency + ' ' + n.toLocaleString('en', { minimumFractionDigits: dec, maximumFractionDigits: dec }); }
    catch (e) { return currency + ' ' + n; }
  }
  // The Worker sends every order as lines and a total (present() in
  // worker/customers.js); the fallbacks only cover a page older than that.
  function lines(o) { return o.lines && o.lines.length ? o.lines : [{ product: o.product, quantity: o.quantity, unit_price: o.unit_price }]; }
  function total(o) { return money(typeof o.total === 'number' ? o.total : o.unit_price * o.quantity, o.currency); }
  function lineText(l) { return l.quantity + ' x ' + (S.products[l.product] || l.product); }
  function item(o) { return lines(o).map(lineText).join(', '); }
  function first(name) { return String(name || '').trim().split(/\s+/)[0] || 'there'; }
  function country(o) { return o.country === 'OTHER' ? (o.country_other || 'Other') : o.country; }
  function payKey(o) {
    if (o.payment_status === 'paid' || o.payment_status === 'refunded') return o.payment_status;
    return o.payment_method === 'cod' ? 'cod' : 'unpaid';
  }
  function stageTime(o) { return o.stage_at || o.updated_at || o.created_at; }
  function isLate(o) {
    var hrs = (Date.now() - new Date(stageTime(o)).getTime()) / 3600000;
    if (o.status === 'new') return hrs > S.late.newHours;
    if (o.status === 'shipped') return hrs / 24 > (o.country === 'IN' ? S.late.shippedDaysIndia : S.late.shippedDaysOther);
    return false;
  }
  function waitingPay(o) {
    return ['confirmed', 'packed', 'on_hold'].indexOf(o.status) !== -1 && payKey(o) === 'unpaid';
  }
  function matches(o) {
    if (!S.q) return true;
    var q = S.q.toLowerCase(), digits = q.replace(/[^0-9]/g, '');
    var hay = [o.id, o.name, o.email, o.city, o.country_other].join(' ').toLowerCase();
    if (hay.indexOf(q) !== -1) return true;
    return digits.length >= 4 && String(o.phone).replace(/[^0-9]/g, '').indexOf(digits) !== -1;
  }

  /* ---------- API ---------- */
  function api(method, path, body) {
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return fetch(path, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok) return d;
        if (r.status === 403 && d.error === 'not_staff') { showGate(d.email); }
        var e = new Error(d.message || (r.status === 403 ? 'Signed out, or not allowed. Reload to sign in again.' : 'Something went wrong (' + r.status + ').'));
        e.status = r.status; e.data = d;
        throw e;
      });
    });
  }

  /* ---------- start ---------- */
  function showGate(email) {
    $('loading').hidden = true;
    $('app').hidden = true;
    $('gate').hidden = false;
    $('gate-text').textContent = (email ? email + ' is signed in, but is not on the team. ' : 'This account is not on the team. ') +
      'Ask the Owner to add this address on the Team page, then reload.';
  }

  function start() {
    api('GET', '/api/admin/me').then(function (me) {
      S.me = me;
      $('who').textContent = me.name + (me.role === 'owner' ? ' (Owner)' : '');
      $('tab-team').hidden = me.role !== 'owner';
      $('tab-analytics').hidden = me.role !== 'owner';
      Array.prototype.forEach.call(document.querySelectorAll('.owner-only'), function (n) { n.hidden = me.role !== 'owner'; });
      $('loading').hidden = true;
      $('app').hidden = false;
      S.sound = store('sok_ops_sound') === '1';
      paintSound();
      fillStageFilter();
      // The alert email links here with ?order=<id>: open that order.
      var linked = null;
      try { linked = new URLSearchParams(location.search).get('order'); } catch (e) { /* old browser */ }
      load(true).then(function () {
        if (linked && /^SOK-\d{6}-[A-Z0-9]{4}$/.test(linked)) {
          openOrder(linked);
          try { history.replaceState(null, '', location.pathname); } catch (e) { /* keep the address */ }
        }
      });
      S.timer = setInterval(function () { if (!document.hidden) load(false); }, POLL_MS);
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) { S.unseen = 0; paintTitle(); load(false); }
      });
    }).catch(function (e) {
      if (e.data && e.data.error === 'not_staff') return;
      $('loading').hidden = false;
      clear($('loading'));
      add($('loading'), h('p', { class: 'msg err', text: e.message }));
    });
  }

  function load(firstTime) {
    return api('GET', '/api/admin/orders').then(function (d) {
      S.products = d.products || {};
      if (d.late) S.late = d.late;
      var incoming = d.orders || [];
      var fresh = [];
      if (S.seen) incoming.forEach(function (o) { if (!S.seen[o.id] && o.status === 'new') fresh.push(o); });
      S.seen = {};
      incoming.forEach(function (o) { S.seen[o.id] = true; });
      S.orders = incoming;
      $('msg').hidden = true;
      render();
      if (fresh.length && !firstTime) alertNew(fresh);
      if (S.open) {
        var now = incoming.filter(function (o) { return o.id === S.open.id; })[0];
        if (now && now.version !== S.open.version) openOrder(now.id, true);
      }
      return fresh.length;
    }).catch(function (e) {
      var m = $('msg');
      m.textContent = e.message;
      m.className = 'msg err';
      m.hidden = false;
    });
  }

  /* ---------- alerts ---------- */
  function paintSound() {
    var b = $('alerts');
    b.textContent = S.sound ? 'Sound on' : 'Sound off';
    b.setAttribute('aria-pressed', S.sound ? 'true' : 'false');
  }
  function paintTitle() {
    document.title = (S.unseen ? '(' + S.unseen + ') ' : '') + 'Orders | Saffron of Kashmir operations';
  }
  var audio = null;
  function beep() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.18].forEach(function (t) {
        var o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = 880; o.type = 'sine';
        g.gain.setValueAtTime(0.0001, audio.currentTime + t);
        g.gain.exponentialRampToValueAtTime(0.25, audio.currentTime + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + t + 0.15);
        o.connect(g); g.connect(audio.destination);
        o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.16);
      });
    } catch (e) { /* no sound on this browser */ }
  }
  function alertNew(list) {
    if (document.hidden) { S.unseen += list.length; paintTitle(); }
    if (S.sound) beep();
    try {
      if (window.Notification && Notification.permission === 'granted') {
        var o = list[0];
        new Notification(list.length === 1 ? 'New order ' + o.id : list.length + ' new orders',
          { body: list.length === 1 ? item(o) + ', ' + total(o) : 'Open the console to see them.', tag: 'sok-order' });
      }
    } catch (e) { /* notifications unavailable */ }
    toast(list.length === 1 ? 'New order ' + list[0].id : list.length + ' new orders');
  }
  $('alerts').addEventListener('click', function () {
    S.sound = !S.sound;
    store('sok_ops_sound', S.sound ? '1' : '0');
    paintSound();
    if (S.sound) {
      beep();
      try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { /* ignore */ }
    }
  });

  /* ---------- rendering ---------- */
  function render() {
    renderStats();
    paintAlertWarn();
    if (S.view === 'board') renderBoard();
    if (S.view === 'list') renderList();
    if (S.view === 'customers') renderCustomers();
  }

  function renderStats() {
    var open = S.orders.filter(function (o) { return CLOSED.indexOf(o.status) === -1 && o.status !== 'delivered'; });
    var n = function (f) { return S.orders.filter(f).length; };
    var cells = [
      ['New', n(function (o) { return o.status === 'new'; }), false],
      ['Late', n(isLate), n(isLate) > 0],
      ['Waiting on payment', n(waitingPay), false],
      ['On the way', n(function (o) { return o.status === 'shipped'; }), false],
      ['Open orders', open.length, false]
    ];
    var box = $('stats');
    clear(box);
    cells.forEach(function (c) { add(box, h('div', { class: 'stat' + (c[2] ? ' warn' : '') }, h('b', { text: String(c[1]) }), h('span', { text: c[0] }))); });
  }

  function boardOrders(stage) {
    var cut = Date.now() - DELIVERED_DAYS * 86400000;
    var list = S.orders.filter(function (o) {
      if (o.status !== stage || !matches(o)) return false;
      return stage !== 'delivered' || new Date(stageTime(o)).getTime() >= cut;
    });
    list.sort(function (a, b) {
      var d = new Date(stageTime(a)) - new Date(stageTime(b));
      return stage === 'delivered' ? -d : d;
    });
    return list;
  }

  function card(o) {
    var late = isLate(o), pk = payKey(o);
    var c = h('button', { type: 'button', class: 'card' + (late ? ' late' : ''), draggable: 'true', 'data-id': o.id,
      onclick: function () { openOrder(o.id); },
      ondragstart: function (e) { e.dataTransfer.setData('text/plain', o.id); e.dataTransfer.effectAllowed = 'move'; } },
      h('div', { class: 'row' }, h('span', { class: 'id', text: o.id }), h('span', { class: 'age' + (late ? ' late' : ''), title: 'In this stage since ' + when(stageTime(o)), text: (late ? 'Late, ' : '') + ago(stageTime(o)) })),
      h('div', { class: 'name', text: o.name }),
      h('div', { class: 'item', text: item(o) }),
      h('div', { class: 'row foot' }, h('span', { class: 'total', text: total(o) }), h('span', null,
        o.trust && o.trust.level === 'low' ? h('span', { class: 'trust low', title: 'Trust ' + o.trust.score + ' of 100', text: 'Check' }) : null, ' ',
        h('span', { class: 'badge ' + pk, text: PAY[pk] }), ' ', h('span', { class: 'muted', text: country(o) }))));
    return c;
  }

  function renderBoard() {
    var board = $('board'), chips = $('stage-chips');
    clear(board); clear(chips);
    BOARD.forEach(function (stage) {
      var list = boardOrders(stage);
      add(chips, h('button', { type: 'button', class: 'btn small' + (S.mobileStage === stage ? ' primary' : ''), text: STAGE[stage] + ' ' + list.length,
        onclick: function () { S.mobileStage = stage; renderBoard(); } }));
      var cards = h('div', { class: 'cards' });
      if (!list.length) add(cards, h('div', { class: 'empty', text: stage === 'delivered' ? 'Nothing delivered in the last ' + DELIVERED_DAYS + ' days' : 'Nothing here' }));
      list.forEach(function (o) { add(cards, card(o)); });
      var col = h('section', { class: 'col' + (S.mobileStage === stage ? ' active' : ''), stage: stage, 'aria-label': STAGE[stage],
        ondragover: function (e) { e.preventDefault(); col.classList.add('drop'); },
        ondragleave: function () { col.classList.remove('drop'); },
        ondrop: function (e) {
          e.preventDefault(); col.classList.remove('drop');
          var id = e.dataTransfer.getData('text/plain');
          var o = byId(id);
          if (o && o.status !== stage) requestMove(o, stage === 'on_hold' ? 'on_hold' : stage);
        } },
        h('header', null, h('span', { text: STAGE[stage] }), h('span', { class: 'count', text: String(list.length) })), cards);
      add(board, col);
    });
  }

  function fillStageFilter() {
    var sel = $('f-stage');
    clear(sel);
    [['open', 'Open'], ['all', 'All']].concat(Object.keys(STAGE).map(function (k) { return [k, STAGE[k]]; }))
      .forEach(function (p) { add(sel, h('option', { value: p[0], text: p[1] })); });
  }

  function renderList() {
    var st = $('f-stage').value || 'open', pay = $('f-pay').value;
    var rows = S.orders.filter(function (o) {
      if (!matches(o)) return false;
      if (st === 'open' && (CLOSED.indexOf(o.status) !== -1 || o.status === 'delivered')) return false;
      if (st !== 'open' && st !== 'all' && o.status !== st) return false;
      if (pay && payKey(o) !== pay) return false;
      return true;
    });
    var body = $('list-body');
    clear(body);
    rows.forEach(function (o) {
      var pk = payKey(o);
      add(body, h('tr', { class: 'click', tabindex: '0', onclick: function () { openOrder(o.id); },
        onkeydown: function (e) { if (e.key === 'Enter') openOrder(o.id); } },
        h('td', { class: 'mono', text: o.id }),
        h('td', { text: when(o.created_at) }),
        h('td', { text: o.name }),
        h('td', { class: 'wrap', text: item(o) }),
        h('td', { text: total(o) }),
        h('td', null, h('span', { class: 'pill', stage: o.status, text: STAGE[o.status] || o.status }), isLate(o) ? h('span', { class: 'age late', text: ' Late' }) : null),
        h('td', null, h('span', { class: 'badge ' + pk, text: PAY[pk] })),
        h('td', { text: country(o) }),
        h('td', null, o.trust ? h('span', { class: 'trust ' + o.trust.level, text: String(o.trust.score) }) : null)));
    });
    if (!rows.length) add(body, h('tr', null, h('td', { colspan: '9', class: 'muted', text: 'No orders match.' })));
    $('list-count').textContent = rows.length + ' of ' + S.orders.length + ' orders';
  }

  function byId(id) { return S.orders.filter(function (o) { return o.id === id; })[0] || null; }
  function replaceOrder(o) {
    var i = S.orders.findIndex(function (x) { return x.id === o.id; });
    if (i === -1) S.orders.unshift(o); else S.orders[i] = o;
  }

  /* ---------- stage moves ---------- */
  // Mirrors checkMove in worker/console.js so the dialog can ask for the
  // right fields up front. The Worker still decides; if they ever disagree,
  // its answer reopens the dialog with the fields it named.
  function needs(o, to) {
    var f = [];
    if (to === 'on_hold' || to === 'cancelled' || to === 'returned') return ['reason'];
    var i = MAIN.indexOf(to);
    if (i >= MAIN.indexOf('confirmed') && !o.payment_method) f.push('payment_method');
    if (i >= MAIN.indexOf('packed') && o.payment_status !== 'paid' && o.payment_method !== 'cod') f.push('payment_status');
    if (i >= MAIN.indexOf('shipped')) { if (!o.courier) f.push('courier'); if (!o.tracking) f.push('tracking'); }
    return f;
  }
  function moveProblem(o, to) {
    if (CLOSED.indexOf(o.status) !== -1 && S.me.role !== 'owner') return 'Only the Owner can reopen a cancelled or returned order.';
    if (to === 'on_hold' && PRE_SHIP.indexOf(o.status) === -1) return 'Only an order that has not shipped can go on hold.';
    if (to === 'cancelled' && PRE_SHIP.indexOf(o.status) === -1 && o.status !== 'on_hold') return 'A shipped order cannot be cancelled. Mark it returned instead.';
    if (to === 'returned' && o.status !== 'shipped' && o.status !== 'delivered') return 'Only a shipped or delivered order can be returned.';
    return null;
  }

  function requestMove(o, to, fields) {
    var problem = moveProblem(o, to);
    if (problem) { toast(problem, true); return; }
    var need = fields || needs(o, to);
    if (!need.length) { sendPatch(o, { stage: to }).catch(function () {}); return; }
    var dlg = $('move-dialog'), box = $('move-fields');
    $('move-title').textContent = 'Move ' + o.id + ' to ' + STAGE[to];
    $('move-help').textContent = need.indexOf('reason') !== -1 ? 'Say why, so the team knows later.' : 'Fill these in first.';
    clear(box);
    var inputs = {};
    need.forEach(function (k) {
      var el;
      if (k === 'payment_method') {
        el = h('select', { name: k }, h('option', { value: '', text: 'Choose' }), Object.keys(METHOD).map(function (m) { return h('option', { value: m, text: METHOD[m] }); }));
      } else if (k === 'payment_status') {
        el = h('select', { name: k }, h('option', { value: 'paid', text: 'Paid' }), h('option', { value: 'cod', text: 'Cash on delivery (pays when it arrives)' }));
      } else if (k === 'reason') {
        el = h('textarea', { name: k, rows: '3', maxlength: '300' });
      } else {
        el = h('input', { type: 'text', name: k, maxlength: k === 'courier' ? '60' : '80', list: k === 'courier' ? 'couriers' : null });
        if (k === 'courier' && o.courier) el.value = o.courier;
        if (k === 'tracking' && o.tracking) el.value = o.tracking;
      }
      inputs[k] = el;
      var hint = k === 'payment_status' ? h('span', { class: 'hint', text: 'An order is packed only once it is paid, or when the customer pays on delivery.' }) : null;
      add(box, h('label', { class: 'field' + (k === 'reason' ? ' wide' : '') }, FIELD[k], el, hint));
    });
    var form = $('move-form');
    form.onsubmit = function (e) {
      e.preventDefault();
      var body = { stage: to }, bad = false;
      Object.keys(inputs).forEach(function (k) {
        var v = inputs[k].value.trim();
        inputs[k].classList.remove('bad');
        if (k === 'payment_status') return;
        if (!v) { inputs[k].classList.add('bad'); bad = true; }
        body[k] = v;
      });
      // "Cash on delivery" answers the payment question by setting the method.
      if (inputs.payment_status) {
        if (inputs.payment_status.value === 'cod') body.payment_method = 'cod';
        else body.payment_status = 'paid';
      }
      if (bad) return;
      dlg.close();
      sendPatch(o, body).catch(function () {});
    };
    $('move-cancel').onclick = function () { dlg.close(); };
    dlg.showModal();
    var firstInput = box.querySelector('select, input, textarea');
    if (firstInput) firstInput.focus();
  }

  function sendPatch(o, body) {
    body.version = o.version;
    return api('PATCH', '/api/admin/orders/' + encodeURIComponent(o.id), body).then(function (d) {
      replaceOrder(d.order);
      render();
      if (S.open && S.open.id === d.order.id) { S.open = d.order; S.openEvents = d.events || S.openEvents; renderDrawer(); }
      if (d.changed) toast(body.stage ? o.id + ' moved to ' + STAGE[d.order.status] : 'Saved');
      return d;
    }).catch(function (e) {
      var d = e.data || {};
      if (e.status === 409 && d.order) {
        replaceOrder(d.order); render();
        if (S.open && S.open.id === d.order.id) openOrder(d.order.id, true);
        toast(d.message, true);
      } else if (d.error === 'missing' && body.stage) {
        requestMove(byId(o.id) || o, body.stage, d.fields);
      } else {
        toast(e.message, true);
      }
      throw e;
    });
  }

  /* ---------- order drawer ---------- */
  function openOrder(id, quiet) {
    return api('GET', '/api/admin/orders/' + encodeURIComponent(id)).then(function (d) {
      S.openCust = null;
      S.open = d.order; S.openEvents = d.events || []; S.names = Object.assign({}, S.names, d.names || {});
      replaceOrder(d.order);
      if (!quiet) render();
      renderDrawer();
      $('backdrop').hidden = false;
      var dr = $('drawer');
      if (dr.hidden) dr.hidden = false;
      if (!quiet) dr.focus();
    }).catch(function (e) { toast(e.message, true); });
  }
  function closeDrawer() {
    S.open = null; S.openCust = null;
    $('drawer').hidden = true;
    $('backdrop').hidden = true;
  }
  $('backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('drawer').hidden && !document.querySelector('dialog[open]')) closeDrawer();
  });

  function waLink(o, text) {
    return 'https://wa.me/' + String(o.phone).replace(/[^0-9]/g, '') + '?text=' + encodeURIComponent(text);
  }
  function waTexts(o) {
    var name = first(o.name);
    var out = [['Order received', 'Hi ' + name + ', this is Saffron of Kashmir. We have your order ' + o.id + ': ' + item(o) +
      ', ' + total(o) + ' plus delivery. Please confirm your delivery address and how you would like to pay.']];
    if (o.payment_status === 'paid') out.push(['Payment received', 'Hi ' + name + ', we have received your payment for order ' + o.id +
      '. We will send you the tracking number as soon as it ships.']);
    if (o.tracking) out.push(['Shipped', 'Hi ' + name + ', your order ' + o.id + ' has shipped' + (o.courier ? ' with ' + o.courier : '') +
      '. Tracking number: ' + o.tracking + '.']);
    if (o.status === 'delivered') out.push(['Ask for feedback', 'Hi ' + name + ', this is Saffron of Kashmir. Your order ' + o.id +
      ' should be with you now. How did you find the saffron? A line back here helps us a lot.']);
    return out;
  }

  function eventLine(e) {
    var who = S.names[e.actor] || e.actor, d = e.detail || {};
    if (e.kind === 'stage') {
      return [who + ' moved it from ' + (STAGE[d.from] || d.from) + ' to ' + (STAGE[d.to] || d.to), d.reason ? h('div', { class: 'quote', text: d.reason }) : null];
    }
    if (e.kind === 'payment') {
      var t = d.to || {};
      return [who + ' set payment to ' + (PAY[t.status] || t.status) + (t.method ? ', ' + (METHOD[t.method] || t.method) : '')];
    }
    if (e.kind === 'shipping') {
      var s = d.to || {};
      return [who + ' set shipping to ' + ([s.courier, s.tracking].filter(Boolean).join(', ') || 'blank')];
    }
    if (e.kind === 'note') return [who + ' added a note', h('div', { class: 'quote', text: d.text || '' })];
    return [who + ' changed ' + e.kind];
  }

  function renderDrawer() {
    var o = S.open, dr = $('drawer');
    if (!o) return;
    clear(dr);
    var owner = S.me.role === 'owner', closed = CLOSED.indexOf(o.status) !== -1;

    // header
    add(dr, h('div', { class: 'dhead' },
      h('div', null, h('h2', { text: o.id }), h('div', { class: 'sub', text: 'Placed ' + when(o.created_at) + (o.source && o.source !== 'web' ? ' by ' + o.source : ' on the website') })),
      h('span', { class: 'pill', stage: o.status, text: STAGE[o.status] || o.status }),
      h('button', { type: 'button', class: 'btn ghost close', 'aria-label': 'Close', text: 'Close', onclick: closeDrawer })));

    var body = h('div', { class: 'dbody' });
    add(dr, body);

    // actions
    var acts = h('div', { class: 'actions' });
    var nx = NEXT[o.status] || (o.status === 'on_hold' ? (o.hold_from || 'new') : null);
    if (nx && !closed) add(acts, h('button', { type: 'button', class: 'btn primary', text: (o.status === 'on_hold' ? 'Resume: ' : 'Move to ') + STAGE[nx], onclick: function () { requestMove(o, nx); } }));
    if (PRE_SHIP.indexOf(o.status) !== -1) add(acts, h('button', { type: 'button', class: 'btn', text: 'Put on hold', onclick: function () { requestMove(o, 'on_hold'); } }));
    if (PRE_SHIP.indexOf(o.status) !== -1 || o.status === 'on_hold') add(acts, h('button', { type: 'button', class: 'btn danger', text: 'Cancel order', onclick: function () { requestMove(o, 'cancelled'); } }));
    if (o.status === 'shipped' || o.status === 'delivered') add(acts, h('button', { type: 'button', class: 'btn danger', text: 'Mark returned', onclick: function () { requestMove(o, 'returned'); } }));
    if (closed && owner) add(acts, h('button', { type: 'button', class: 'btn', text: 'Reopen as Confirmed', onclick: function () { requestMove(o, 'confirmed'); } }));
    if (closed && !owner) add(acts, h('span', { class: 'muted', text: 'Closed. Only the Owner can reopen it.' }));
    var moveSel = h('select', { 'aria-label': 'Move to any stage' }, h('option', { value: '', text: 'Move to...' }),
      Object.keys(STAGE).filter(function (k) { return k !== o.status; }).map(function (k) { return h('option', { value: k, text: STAGE[k] }); }));
    moveSel.addEventListener('change', function () { var v = moveSel.value; moveSel.value = ''; if (v) requestMove(o, v); });
    if (!closed || owner) add(acts, moveSel);
    if (o.status === 'on_hold' && o.hold_from) add(body, h('div', { class: 'msg', text: 'On hold. It goes back to ' + STAGE[o.hold_from] + ' when resumed.' }));
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Next step' }), acts));

    // customer
    var addr = [o.address, [[o.city, o.region].filter(Boolean).join(', '), o.postal_code].filter(Boolean).join(' '), country(o)].filter(Boolean).join('\n');
    var kv = h('dl', { class: 'kv' });
    function row(k, v) { if (v == null || v === '') return; add(kv, [h('dt', { text: k }), h('dd', null, v)]); }
    row('Name', o.name);
    row('Mobile', h('a', { href: 'https://wa.me/' + String(o.phone).replace(/[^0-9]/g, ''), target: '_blank', rel: 'noopener', text: o.phone + ' (WhatsApp)' }));
    row('Email', o.email ? h('a', { href: 'mailto:' + o.email, text: o.email }) : null);
    row('Prefers', o.contact_pref === 'email' ? 'Email' : 'WhatsApp');
    row('Address', addr);
    row('Their note', o.notes);
    row('News and offers', o.marketing_optin === 1 ? 'Ticked yes on the order form' : null);
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Customer' }), kv,
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', text: 'Copy address', onclick: function () {
        var t = o.name + '\n' + addr + '\n' + o.phone;
        (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast('Address copied'); }, function () { toast('Copy did not work in this browser', true); });
      } }), o.customer_id ? h('button', { type: 'button', class: 'btn small', text: 'Open customer', onclick: function () { openCustomer(o.customer_id); } }) : null)));

    // order
    var kv2 = h('dl', { class: 'kv' });
    var ls = lines(o);
    if (ls.length === 1) {
      add(kv2, [h('dt', { text: 'Item' }), h('dd', { text: item(o) })]);
      add(kv2, [h('dt', { text: 'Estimate' }), h('dd', { text: total(o) + ' (' + money(ls[0].unit_price, o.currency) + ' each), plus delivery' })]);
    } else {
      add(kv2, [h('dt', { text: 'Items' }), h('dd', null, h('ul', { class: 'lines' }, ls.map(function (l) {
        return h('li', { text: lineText(l) + ', ' + money(l.unit_price, o.currency) + ' each' });
      })))]);
      add(kv2, [h('dt', { text: 'Estimate' }), h('dd', { text: total(o) + ' for ' + ls.length + ' items, plus delivery' })]);
    }
    if (o.source === 'web') add(kv2, [h('dt', { text: 'Email alert' }), h('dd', null, alertText(o))]);
    if (o.ref_first || o.ref_last) add(kv2, [h('dt', { text: 'Came from' }), h('dd', { text: [o.ref_first, o.ref_last && o.ref_last !== o.ref_first ? 'last ' + o.ref_last : ''].filter(Boolean).join(', ') })]);
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Order' }), kv2));
    add(body, trustBox(o));

    // payment and shipping
    var ps = h('select', { 'aria-label': 'Payment status' }, Object.keys(PAY).filter(function (k) { return k !== 'cod'; }).map(function (k) { return h('option', { value: k, text: PAY[k] }); }));
    ps.value = o.payment_status;
    var pm = h('select', { 'aria-label': 'Payment method' }, h('option', { value: '', text: 'Not set' }), Object.keys(METHOD).map(function (k) { return h('option', { value: k, text: METHOD[k] }); }));
    pm.value = o.payment_method || '';
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Payment' }),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Status', ps), h('label', { class: 'field' }, 'Method', pm)),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', text: 'Save payment', onclick: function () {
        sendPatch(o, { payment_status: ps.value, payment_method: pm.value || null }).catch(function () {});
      } }))));
    var cr = h('input', { type: 'text', maxlength: '60', list: 'couriers', 'aria-label': 'Courier' }); cr.value = o.courier || '';
    var tr = h('input', { type: 'text', maxlength: '80', 'aria-label': 'Tracking number' }); tr.value = o.tracking || '';
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Shipping' }),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Courier', cr), h('label', { class: 'field' }, 'Tracking number', tr)),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', text: 'Save shipping', onclick: function () {
        sendPatch(o, { courier: cr.value, tracking: tr.value }).catch(function () {});
      } }))));

    // WhatsApp texts
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Message on WhatsApp' }),
      h('div', { class: 'actions' }, waTexts(o).map(function (t) { return h('a', { class: 'btn small', href: waLink(o, t[1]), target: '_blank', rel: 'noopener', title: t[1], text: t[0] }); })),
      h('p', { class: 'muted', text: 'Opens WhatsApp with the text filled in. Nothing is sent until you press send.' })));

    // timeline and note
    var tl = h('ol', { class: 'timeline' });
    S.openEvents.slice().reverse().forEach(function (e) {
      add(tl, h('li', null, h('span', { class: 'dot ' + e.kind }), h('div', null, h('div', null, eventLine(e)), h('div', { class: 'when', text: when(e.at) }))));
    });
    add(tl, h('li', null, h('span', { class: 'dot' }), h('div', null, h('div', { text: 'Order placed' + (o.source && o.source !== 'web' ? ' (' + o.source + ')' : ' on the website') }), h('div', { class: 'when', text: when(o.created_at) }))));
    var note = h('textarea', { rows: '2', maxlength: '1000', placeholder: 'Add a note for the team', 'aria-label': 'Note' });
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Timeline' }),
      h('div', { class: 'actions' }, note, h('button', { type: 'button', class: 'btn small', text: 'Add note', onclick: function () {
        var t = note.value.trim();
        if (!t) { note.classList.add('bad'); return; }
        api('POST', '/api/admin/orders/' + encodeURIComponent(o.id) + '/notes', { text: t }).then(function (d) {
          S.openEvents = d.events || S.openEvents; renderDrawer(); toast('Note added');
        }).catch(function (e) { toast(e.message, true); });
      } })), tl));
  }

  // The trust check, with the visit history and network it was worked out
  // from. The Worker computes it on every read; only the Owner gets the IP.
  function trustBox(o) {
    var box = h('div', { class: 'box' }, h('h3', { text: 'Trust check' }));
    var tr = o.trust;
    if (tr) {
      add(box, h('p', null, h('span', { class: 'trust ' + tr.level, text: TRUST[tr.level] + ', ' + tr.score + ' of 100' })));
      add(box, h('ul', { class: 'reasons' }, tr.reasons.map(function (r) {
        return h('li', null, h('span', { class: 'pts ' + (r.points > 0 ? 'up' : r.points < 0 ? 'down' : 'zero'), text: r.points > 0 ? '+' + r.points : String(r.points) }), h('span', { text: r.text }));
      })));
      add(box, h('p', { class: 'muted', text: 'Starts at 50 and moves with each line above. A guide to which orders to check on WhatsApp before packing, never a reason on its own to refuse one.' }));
    }
    var j = o.journey;
    add(box, h('h4', { text: 'Visits before this order' }));
    if (j) {
      var kv = h('dl', { class: 'kv' });
      var prods = Object.keys(j.products || {}).map(function (k) { return (S.products[k] || k) + ' (' + j.products[k] + ')'; }).join(', ');
      [['First visit', when(j.first)], ['Last visit', when(j.last)], ['Visits', String(j.visits || 1)], ['Pages viewed', String(j.pages || 0)],
        ['Product pages', prods || 'None'], ['Landed on', j.landing], ['Device', j.device], ['Language', j.lang]].forEach(function (r) {
        if (r[1]) add(kv, [h('dt', { text: r[0] }), h('dd', { text: r[1] })]);
      });
      add(box, kv);
    } else {
      add(box, h('p', { class: 'muted', text: o.source === 'web' ? 'None sent. The browser blocks it, the visitor declined cookies, or the order came before 16 Dec 2026.' : 'Taken by the team, so there is no visit history.' }));
    }
    add(box, h('h4', { text: 'Network' }));
    if (o.net_country || o.net_city || o.net_org) {
      var kn = h('dl', { class: 'kv' });
      [['Location', [o.net_city, o.net_region, o.net_country].filter(Boolean).join(', ')], ['Provider', (o.net_org || '') + (o.net_asn ? ' (AS' + o.net_asn + ')' : '')],
        ['Time zone', o.net_tz]].forEach(function (r) { if (r[1]) add(kn, [h('dt', { text: r[0] }), h('dd', { text: r[1] })]); });
      if (S.me.role === 'owner') add(kn, [h('dt', { text: 'IP address' }), h('dd', { class: 'mono', text: o.ip || 'Deleted after 90 days' })]);
      add(box, kn);
      add(box, h('p', { class: 'muted', text: 'Read by Cloudflare from the IP address the order was sent from. A mobile network, a VPN or iCloud Private Relay can show a different city or country.' }));
    } else {
      add(box, h('p', { class: 'muted', text: o.source === 'web' ? 'Not recorded: the order came before 16 Dec 2026.' : 'Taken by the team, so there is no network record.' }));
    }
    return box;
  }

  /* ---------- customers ---------- */
  var CH = { web: 'Website', whatsapp: 'WhatsApp', phone: 'Phone', instagram: 'Instagram', other: 'Other' };
  var OFFERS = { yes: 'Said yes', no: 'Said no', unknown: 'Not asked' };
  var ACTOR = { 'order form': 'The customer, on the order form', system: 'The console' };
  var EDIT_FIELD = { name: 'Name', email: 'Email', city: 'City', address: 'Address', postal_code: 'Postal code', country: 'Country' };
  function actor(a) { return S.names[a] || ACTOR[a] || a; }
  function custValue(c) {
    return [c.value_aed > 0 ? money(c.value_aed, 'AED') : '', c.value_inr > 0 ? money(c.value_inr, 'INR') : ''].filter(Boolean).join(', ');
  }
  function matchesCust(c) {
    if (!S.q) return true;
    var q = S.q.toLowerCase(), digits = q.replace(/[^0-9]/g, '');
    if ([c.name, c.email, c.city, c.country].join(' ').toLowerCase().indexOf(q) !== -1) return true;
    return digits.length >= 4 && String(c.phone).indexOf(digits) !== -1;
  }
  function offersPill(m) { return h('span', { class: 'offers ' + (m || 'unknown'), text: 'Offers: ' + (OFFERS[m] || OFFERS.unknown) }); }

  function loadCustomers() {
    return api('GET', '/api/admin/customers').then(function (d) {
      S.customers = d.customers || []; S.custLoaded = true;
      if (S.view === 'customers') renderCustomers();
    }).catch(function (e) { toast(e.message, true); });
  }
  function renderCustomers() {
    var mk = $('f-mkt').value, oc = $('f-cust').value;
    var rows = S.customers.filter(function (c) {
      if (!matchesCust(c)) return false;
      if (mk && c.marketing !== mk) return false;
      if (oc === 'open' && !(c.open_orders > 0)) return false;
      if (oc === 'ordered' && !(c.orders > 0)) return false;
      if (oc === 'none' && c.orders > 0) return false;
      return true;
    });
    var body = $('cust-body');
    clear(body);
    rows.forEach(function (c) {
      add(body, h('tr', { class: 'click', tabindex: '0', onclick: function () { openCustomer(c.id); },
        onkeydown: function (e) { if (e.key === 'Enter') openCustomer(c.id); } },
        h('td', { text: c.name }),
        h('td', { class: 'mono', text: '+' + c.phone }),
        h('td', { text: [c.city, c.country].filter(Boolean).join(', ') }),
        h('td', { text: day(c.first_contact_at) + ', ' + (CH[c.first_channel] || c.first_channel) }),
        h('td', { title: when(c.last_contact_at), text: ago(c.last_contact_at) + ' ago' }),
        h('td', { text: c.orders + (c.open_orders ? ' (' + c.open_orders + ' open)' : '') }),
        h('td', { text: custValue(c) }),
        h('td', null, h('span', { class: 'offers ' + c.marketing, text: OFFERS[c.marketing] || c.marketing }))));
    });
    if (!rows.length) add(body, h('tr', null, h('td', { colspan: '8', class: 'muted', text: S.custLoaded ? 'No customers match.' : 'Loading...' })));
    var yes = S.customers.filter(function (c) { return c.marketing === 'yes'; }).length;
    $('cust-count').textContent = rows.length + ' of ' + S.customers.length + ' customers, ' + yes + ' said yes to offers';
  }

  function openCustomer(id) {
    return api('GET', '/api/admin/customers/' + encodeURIComponent(id)).then(function (d) {
      showCustomer(d);
      $('backdrop').hidden = false;
      var dr = $('drawer');
      if (dr.hidden) dr.hidden = false;
      dr.focus();
    }).catch(function (e) { toast(e.message, true); });
  }
  function showCustomer(d) {
    S.open = null;
    S.openCust = d.customer; S.custOrders = d.orders || []; S.custEvents = d.events || [];
    S.names = Object.assign({}, S.names, d.names || {});
    var i = S.customers.findIndex(function (c) { return c.id === d.customer.id; });
    if (i !== -1) S.customers[i] = d.customer;
    renderCustomerDrawer();
    if (S.view === 'customers') renderCustomers();
  }
  function custEventLine(e) {
    var who = actor(e.actor), d = e.detail || {};
    if (e.kind === 'note') return [who + ' added a note', h('div', { class: 'quote', text: d.text || '' })];
    if (e.kind === 'import') return [who + ' imported this customer' + (d.batch ? ' (' + d.batch + ', row ' + d.row + ')' : ''), d.notes ? h('div', { class: 'quote', text: d.notes }) : null];
    if (e.kind === 'marketing') return [who + ' set offers to ' + (OFFERS[d.to] || d.to) + (d.order ? ' with order ' + d.order : ''), d.source ? h('div', { class: 'quote', text: d.source }) : null];
    if (e.kind === 'edit') {
      return [who + ' changed ' + Object.keys(d).map(function (k) { return EDIT_FIELD[k] || k; }).join(', '),
        h('div', { class: 'quote', text: Object.keys(d).map(function (k) { return (EDIT_FIELD[k] || k) + ': ' + (d[k].from || 'blank') + ' to ' + (d[k].to || 'blank'); }).join('\n') })];
    }
    return [who + ' ' + e.kind];
  }

  function renderCustomerDrawer() {
    var c = S.openCust, dr = $('drawer');
    if (!c) return;
    clear(dr);
    add(dr, h('div', { class: 'dhead' },
      h('div', null, h('h2', { class: 'person', text: c.name }), h('div', { class: 'sub', text: 'First contact ' + day(c.first_contact_at) + ' on ' + (CH[c.first_channel] || c.first_channel) + '. Last contact ' + day(c.last_contact_at) + '.' })),
      offersPill(c.marketing),
      h('button', { type: 'button', class: 'btn ghost close', 'aria-label': 'Close', text: 'Close', onclick: closeDrawer })));
    var body = h('div', { class: 'dbody' });
    add(dr, body);

    // contact
    var kv = h('dl', { class: 'kv' });
    function row(k, v) { if (v == null || v === '') return; add(kv, [h('dt', { text: k }), h('dd', null, v)]); }
    row('Mobile', h('a', { href: 'https://wa.me/' + c.phone, target: '_blank', rel: 'noopener', text: '+' + c.phone + ' (WhatsApp)' }));
    row('Email', c.email ? h('a', { href: 'mailto:' + c.email, text: c.email }) : null);
    row('Address', [c.address, [[c.city, c.region].filter(Boolean).join(', '), c.postal_code].filter(Boolean).join(' '), c.country].filter(Boolean).join('\n'));
    row('Orders', c.orders + ' in total, ' + c.delivered + ' delivered' + (c.open_orders ? ', ' + c.open_orders + ' open' : ''));
    row('Value', custValue(c));
    var acts = h('div', { class: 'actions' });
    if (c.delivered > 0) {
      add(acts, h('a', { class: 'btn small', target: '_blank', rel: 'noopener', href: 'https://wa.me/' + c.phone + '?text=' + encodeURIComponent('Hi ' + first(c.name) +
        ', this is Saffron of Kashmir. How did you find the saffron from your last order? A line back here helps us a lot.'), text: 'Ask for feedback' }));
    }
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Contact' }), kv, acts.firstChild ? acts : null));

    // offers permission
    var status = c.marketing === 'yes' ? 'Said yes on ' + day(c.marketing_at) + '.' : c.marketing === 'no' ? 'Said no on ' + day(c.marketing_at) + '.' : 'Not asked yet. Offers go only to people who said yes.';
    var msel = h('select', { 'aria-label': 'Offers answer' }, h('option', { value: '', text: 'Change to...' }), h('option', { value: 'yes', text: 'They said yes' }), h('option', { value: 'no', text: 'They said no' }));
    var mnote = h('input', { type: 'text', maxlength: '200', placeholder: 'Where and when, for example WhatsApp, 12 Dec', 'aria-label': 'Where they said it' });
    add(body, h('div', { class: 'box' }, h('h3', { text: 'News and offers' }),
      h('p', { text: status }), c.marketing_source ? h('p', { class: 'muted', text: 'Recorded from: ' + c.marketing_source }) : null,
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, 'Answer', msel), h('label', { class: 'field' }, 'Where they said it', mnote)),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', text: 'Save answer', onclick: function () {
        mnote.classList.remove('bad'); msel.classList.remove('bad');
        if (!msel.value) { msel.classList.add('bad'); return; }
        if (!mnote.value.trim()) { mnote.classList.add('bad'); toast('Say where and when they told you.', true); return; }
        patchCustomer(c, { marketing: msel.value, marketing_note: mnote.value.trim() });
      } })),
      h('p', { class: 'muted', text: 'Set yes only when the customer asked for news and offers. A no stays a no until they say otherwise.' })));

    // details
    var inputs = {};
    var grid = h('div', { class: 'grid2' });
    [['name', 'Name', 100], ['email', 'Email', 254], ['country', 'Country (two letters)', 2], ['city', 'City', 80], ['region', 'State or emirate', 60], ['postal_code', 'Postal code', 12], ['address', 'Address', 500]].forEach(function (f) {
      var el = f[0] === 'address' ? h('textarea', { rows: '2', maxlength: String(f[2]) }) : h('input', { type: f[0] === 'email' ? 'email' : 'text', maxlength: String(f[2]), list: f[0] === 'country' ? 'country-codes' : null });
      el.value = c[f[0]] || '';
      inputs[f[0]] = el;
      add(grid, h('label', { class: 'field' + (f[0] === 'address' ? ' wide' : '') }, f[1], el));
    });
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Details' }), grid,
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', text: 'Save details', onclick: function () {
        var b = {};
        Object.keys(inputs).forEach(function (k) { inputs[k].classList.remove('bad'); b[k] = k === 'country' ? inputs[k].value.trim().toUpperCase() : inputs[k].value.trim(); });
        patchCustomer(c, b, inputs);
      } })),
      h('p', { class: 'muted', text: 'A name or email you change here is kept, even if the customer types something else on a later order.' })));

    // orders
    var list = h('div', { class: 'olist' });
    S.custOrders.forEach(function (o) {
      add(list, h('button', { type: 'button', class: 'orow', onclick: function () { openOrder(o.id); } },
        h('span', { class: 'mono', text: o.id }), h('span', { text: day(o.created_at) }), h('span', { class: 'wrap', text: item(o) }),
        h('span', { text: total(o) }), h('span', { class: 'pill', stage: o.status, text: STAGE[o.status] || o.status })));
    });
    if (!S.custOrders.length) add(list, h('p', { class: 'muted', text: 'No orders yet.' }));
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Orders' }), list));

    // timeline
    var tl = h('ol', { class: 'timeline' });
    S.custEvents.slice().reverse().forEach(function (e) {
      add(tl, h('li', null, h('span', { class: 'dot ' + e.kind }), h('div', null, h('div', null, custEventLine(e)), h('div', { class: 'when', text: when(e.at) }))));
    });
    add(tl, h('li', null, h('span', { class: 'dot' }), h('div', null, h('div', { text: 'First contact on ' + (CH[c.first_channel] || c.first_channel) }), h('div', { class: 'when', text: when(c.first_contact_at) }))));
    var note = h('textarea', { rows: '2', maxlength: '1000', placeholder: 'Add a note about this customer', 'aria-label': 'Note' });
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Timeline' }),
      h('div', { class: 'actions' }, note, h('button', { type: 'button', class: 'btn small', text: 'Add note', onclick: function () {
        var t = note.value.trim();
        if (!t) { note.classList.add('bad'); return; }
        api('POST', '/api/admin/customers/' + c.id + '/notes', { text: t }).then(function (d) { showCustomer(d); toast('Note added'); })
          .catch(function (e) { toast(e.message, true); });
      } })), tl));
  }
  function patchCustomer(c, body, inputs) {
    body.version = c.version;
    api('PATCH', '/api/admin/customers/' + c.id, body).then(function (d) {
      var changed = d.customer.version !== c.version;
      showCustomer(d);
      toast(changed ? 'Saved' : 'Nothing to change');
    }).catch(function (e) {
      var d = e.data || {};
      (d.fields || []).forEach(function (k) { if (inputs && inputs[k]) inputs[k].classList.add('bad'); });
      toast(e.message, true);
      if (e.status === 409) openCustomer(c.id);
    });
  }

  /* ---------- new order taken by the team ---------- */
  function formEl(f, k) { return f.elements.namedItem(k); }
  $('new-order').addEventListener('click', function () {
    var f = $('new-form');
    f.reset();
    var sel = formEl(f, 'product');
    clear(sel);
    add(sel, h('option', { value: '', text: 'Choose' }));
    Object.keys(S.products).forEach(function (k) { add(sel, h('option', { value: k, text: S.products[k] })); });
    Array.prototype.forEach.call(f.elements, function (el) { el.classList.remove('bad'); });
    $('new-error').hidden = true;
    $('new-dialog').showModal();
    formEl(f, 'name').focus();
  });
  $('new-cancel').addEventListener('click', function () { $('new-dialog').close(); });
  $('new-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, body = {};
    ['name', 'phone', 'country', 'email', 'product', 'quantity', 'channel', 'stage', 'order_date', 'first_contact_date', 'city', 'region',
      'postal_code', 'address', 'unit_price', 'currency', 'marketing', 'notes'].forEach(function (k) {
      var el = formEl(f, k);
      el.classList.remove('bad');
      var v = el.value.trim();
      if (v) body[k] = k === 'country' ? v.toUpperCase() : v;
    });
    var btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    api('POST', '/api/admin/orders', body).then(function (d) {
      $('new-dialog').close();
      S.custLoaded = false;
      if (d.order) { replaceOrder(d.order); render(); toast(d.order.id + ' added'); openOrder(d.order.id); }
    }).catch(function (err) {
      var d = err.data || {};
      (d.fields || []).forEach(function (k) { var el = formEl(f, k === 'first_contact' ? 'first_contact_date' : k); if (el) el.classList.add('bad'); });
      var m = $('new-error');
      m.textContent = d.problems ? d.problems.map(function (p) { return p[1] + '.'; }).join(' ') : err.message;
      m.hidden = false;
    }).then(function () { btn.disabled = false; });
  });

  /* ---------- import (Owner) ---------- */
  var IMPORT_COLS = ['name', 'phone', 'country', 'email', 'city', 'region', 'address', 'postal_code', 'channel', 'first_contact_date', 'marketing',
    'product', 'quantity', 'stage', 'order_date', 'unit_price', 'currency', 'notes'];
  var ALIAS = { mobile: 'phone', whatsapp: 'phone', phone_number: 'phone', mobile_number: 'phone', full_name: 'name', customer: 'name',
    state: 'region', emirate: 'region', postcode: 'postal_code', pin: 'postal_code', pin_code: 'postal_code', zip: 'postal_code', zip_code: 'postal_code',
    first_contact: 'first_contact_date', offers: 'marketing', date: 'order_date', qty: 'quantity', price: 'unit_price', note: 'notes', status: 'stage' };
  var IMPORT_MAX = 2000, CHUNK = 50;
  var IMP = { rows: [], report: null };

  function guide() {
    var g = $('import-guide');
    clear(g);
    [['name, phone, country', 'Needed on every row. Phone with its country code, such as +971 50 123 4567; a local number is read using the country. Country as two letters: AE, IN, SA, QA, OM, KW, BH.'],
      ['email, city, region, address, postal_code', 'Optional. Region is the state in India or the emirate in the UAE.'],
      ['channel', 'Where they reached you: whatsapp (if blank), phone, instagram or other.'],
      ['first_contact_date', 'The day they first messaged, as YYYY-MM-DD. Blank uses the order date, or today.'],
      ['marketing', 'yes only if they asked for news and offers, no if they said no, blank if never asked.'],
      ['product', 'Blank for a contact with no order. Otherwise one of: ' + Object.keys(S.products).join(', ') + '.'],
      ['quantity', 'A whole number. Blank is 1.'],
      ['stage', 'new (still to reply), contacted (waiting for their details), confirmed, delivered (done and paid) or cancelled. Blank is new.'],
      ['order_date', 'As YYYY-MM-DD. Blank is today.'],
      ['unit_price, currency', 'Only if you charged something other than the price list. Currency AED or INR.'],
      ['notes', 'Anything the team should know. Goes on the customer timeline.']].forEach(function (r) {
      add(g, [h('dt', { class: 'mono', text: r[0] }), h('dd', { text: r[1] })]);
    });
  }
  $('import-open').addEventListener('click', function () {
    guide();
    IMP = { rows: [], report: null };
    $('import-file').value = '';
    clear($('import-result'));
    $('import-go').hidden = true;
    $('import-dialog').showModal();
  });
  $('import-close').addEventListener('click', function () { $('import-dialog').close(); });
  $('import-template').addEventListener('click', function (e) {
    e.preventDefault();
    var url = URL.createObjectURL(new Blob(['﻿' + IMPORT_COLS.join(',') + '\r\n'], { type: 'text/csv' }));
    var a = h('a', { href: url, download: 'saffron-import-template.csv' });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  });

  // CSV as Excel and Google Sheets write it: quoted fields, doubled quotes,
  // line breaks inside quotes. The delimiter is whichever of comma,
  // semicolon or tab the header line uses most, because Excel in some
  // regions saves with semicolons.
  function parseCsv(textIn) {
    var t = String(textIn).replace(/^﻿/, '');
    var head = t.split(/\r?\n/)[0] || '';
    var d = [',', ';', '\t'].sort(function (a, b) { return head.split(b).length - head.split(a).length; })[0];
    var rows = [], row = [], cell = '', q = false;
    for (var i = 0; i < t.length; i++) {
      var ch = t[i];
      if (q) {
        if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === d) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && t[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  function readRows(textIn) {
    var all = parseCsv(textIn);
    if (!all.length) return { error: 'The file is empty.' };
    var cols = all[0].map(function (c) { var k = c.trim().toLowerCase().replace(/[\s-]+/g, '_'); return ALIAS[k] || k; });
    var missing = ['name', 'phone', 'country'].filter(function (k) { return cols.indexOf(k) === -1; });
    if (missing.length) return { error: 'The first row needs the column names. Missing: ' + missing.join(', ') + '. Start from the template.' };
    var ignored = cols.filter(function (k) { return k && IMPORT_COLS.indexOf(k) === -1; });
    var rows = [];
    for (var r = 1; r < all.length; r++) {
      var o = { _row: r + 1 }, any = false;
      cols.forEach(function (k, i) { if (IMPORT_COLS.indexOf(k) === -1) return; var v = (all[r][i] || '').trim(); if (v) { o[k] = v; any = true; } });
      if (any) rows.push(o);
    }
    if (!rows.length) return { error: 'No rows under the column names.' };
    if (rows.length > IMPORT_MAX) return { error: 'The file has ' + rows.length + ' rows. Import at most ' + IMPORT_MAX + ' at a time; split it into smaller files.' };
    return { rows: rows, ignored: ignored };
  }
  function runChunks(rows, dry, batch, progress) {
    var sum = { rows: 0, customers_new: 0, customers_merged: 0, orders_new: 0, orders_already: 0, problems: 0 }, report = [];
    var parts = [];
    for (var i = 0; i < rows.length; i += CHUNK) parts.push(rows.slice(i, i + CHUNK));
    var p = Promise.resolve();
    parts.forEach(function (part, n) {
      p = p.then(function () {
        progress(n * CHUNK, rows.length);
        return api('POST', '/api/admin/import', { rows: part, dry_run: dry, batch: batch }).then(function (d) {
          Object.keys(sum).forEach(function (k) { sum[k] += (d.summary && d.summary[k]) || 0; });
          report = report.concat(d.rows || []);
        });
      });
    });
    return p.then(function () { return { summary: sum, rows: report }; });
  }
  function showReport(res, dry, ignored) {
    var box = $('import-result'), s = res.summary;
    clear(box);
    var ok = s.rows - s.problems;
    add(box, h('div', { class: 'msg' + (s.problems ? ' warn' : '') },
      h('strong', { text: dry ? 'Checked ' + s.rows + ' rows. Nothing is saved yet.' : 'Imported ' + ok + ' rows.' }),
      h('ul', null,
        h('li', { text: s.customers_new + ' new customers, ' + s.customers_merged + ' added to customers already in the list' }),
        h('li', { text: s.orders_new + ' new orders' + (s.orders_already ? ', ' + s.orders_already + ' already imported and kept once' : '') }),
        s.problems ? h('li', { text: s.problems + ' rows have a problem and ' + (dry ? 'will be' : 'were') + ' left out. Fix them in the file and import it again.' }) : null,
        ignored && ignored.length ? h('li', { text: 'Columns not used: ' + ignored.join(', ') }) : null)));
    var bad = res.rows.filter(function (r) { return r.problems && r.problems.length; });
    if (bad.length) {
      var tb = h('tbody');
      bad.slice(0, 200).forEach(function (r) {
        r.problems.forEach(function (p) { add(tb, h('tr', null, h('td', { text: String(r.row) }), h('td', { text: r.name || '' }), h('td', { class: 'mono', text: p.column }), h('td', { text: p.message }))); });
      });
      add(box, h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', { text: 'Row' }), h('th', { text: 'Name' }), h('th', { text: 'Column' }), h('th', { text: 'Problem' }))), tb)));
    }
    return ok;
  }
  $('import-file').addEventListener('change', function () {
    var file = this.files && this.files[0], box = $('import-result'), go = $('import-go');
    go.hidden = true;
    clear(box);
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { add(box, h('p', { class: 'msg err', text: 'That file is over 2 MB. Split it into smaller files.' })); return; }
    file.text().then(function (txt) {
      var r = readRows(txt);
      if (r.error) { add(box, h('p', { class: 'msg err', text: r.error })); return; }
      IMP.rows = r.rows; IMP.ignored = r.ignored;
      // The batch label on each customer's timeline: the file and the day.
      IMP.batch = file.name.replace(/[^\w .-]/g, '').slice(0, 26) + ' ' + new Date().toISOString().slice(0, 10);
      var prog = h('p', { class: 'muted', text: 'Checking...' });
      add(box, prog);
      return runChunks(r.rows, true, '', function (done, all) { prog.textContent = 'Checking ' + Math.min(done + CHUNK, all) + ' of ' + all + '...'; }).then(function (res) {
        IMP.report = res;
        var ok = showReport(res, true, r.ignored);
        if (ok > 0) { go.textContent = 'Import ' + ok + ' rows'; go.hidden = false; }
      });
    }).catch(function (e) { clear(box); add(box, h('p', { class: 'msg err', text: e.message })); });
  });
  $('import-go').addEventListener('click', function () {
    var go = this, box = $('import-result');
    if (!IMP.report) return;
    var okRows = {};
    IMP.report.rows.forEach(function (r) { if (!r.problems || !r.problems.length) okRows[r.row] = true; });
    var rows = IMP.rows.filter(function (r) { return okRows[r._row]; });
    go.hidden = true;
    clear(box);
    var prog = h('p', { class: 'muted', text: 'Importing...' });
    add(box, prog);
    runChunks(rows, false, IMP.batch, function (done, all) { prog.textContent = 'Importing ' + Math.min(done + CHUNK, all) + ' of ' + all + '...'; }).then(function (res) {
      showReport(res, false, IMP.ignored);
      IMP.report = null;
      // Choosing the same file again must check it again.
      $('import-file').value = '';
      toast('Import finished');
      S.custLoaded = false;
      loadCustomers(); load(false);
    }).catch(function (e) {
      clear(box);
      add(box, h('p', { class: 'msg err', text: 'The import stopped: ' + e.message + ' Rows sent before this were saved. Import the same file again: customers already there are updated and orders already imported are kept once.' }));
    });
  });

  /* ---------- analytics (Owner) ---------- */
  function loadAnalytics() {
    var box = $('analytics');
    if (!box.firstChild) add(box, h('p', { class: 'muted', text: 'Loading...' }));
    return api('GET', '/api/admin/analytics').then(renderAnalytics).catch(function (e) { clear(box); add(box, h('p', { class: 'msg err', text: e.message })); });
  }
  function num(n, dec) { return n == null ? 'No data yet' : Number(n).toLocaleString('en', { maximumFractionDigits: dec || 0 }); }
  function pct(a, b) { return b ? Math.round(100 * a / b) + '%' : 'No data yet'; }
  function shortDay(iso) { try { return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); } catch (e) { return iso; } }

  function tile(label, value, note) {
    return h('div', { class: 'stat' }, h('b', { text: String(value) }), h('span', { text: label }), note ? h('small', { text: note }) : null);
  }
  // Ranked bars on one baseline, one hue, values printed beside each bar.
  function bars(title, rows, valueText, extraHead, extraCell, noteFn) {
    var max = Math.max.apply(null, rows.map(function (r) { return r.orders; }).concat([1]));
    var list = h('div', { class: 'hbars', role: 'list' });
    rows.forEach(function (r) {
      var bar = h('span', { class: 'bar' });
      bar.style.setProperty('--w', (100 * r.orders / max).toFixed(1) + '%');
      var note = noteFn ? noteFn(r) : '';
      add(list, h('div', { class: 'hbar', role: 'listitem', title: r.key + ': ' + valueText(r) + (note ? ', ' + note : '') },
        h('span', { class: 'label', text: r.key }), h('span', { class: 'track' }, bar), h('span', { class: 'val', text: valueText(r) }),
        note ? h('span', { class: 'note', text: note }) : null));
    });
    if (!rows.length) add(list, h('p', { class: 'muted', text: 'No orders yet.' }));
    var tb = h('tbody');
    rows.forEach(function (r) {
      add(tb, h('tr', null, h('td', { text: r.key }), h('td', { text: String(r.orders) }), h('td', { text: r.aed ? money(r.aed, 'AED') : '' }), h('td', { text: r.inr ? money(r.inr, 'INR') : '' }), extraCell ? h('td', { text: extraCell(r) }) : null));
    });
    return h('div', { class: 'box' }, h('h3', { text: title }), list,
      h('details', { class: 'tview' }, h('summary', { text: 'Show as a table' }),
        h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', { text: title }), h('th', { text: 'Orders' }), h('th', { text: 'Value, AED' }), h('th', { text: 'Value, INR' }), extraHead ? h('th', { text: extraHead }) : null)), tb))));
  }
  function weekChart(weeks) {
    var max = Math.max.apply(null, weeks.map(function (w) { return w.india + w.intl; }).concat([1]));
    var plot = h('div', { class: 'wk-plot', role: 'img', 'aria-label': 'Orders per week for the last 12 weeks, India and international. The table below has the numbers.' });
    weeks.forEach(function (w) {
      var col = h('div', { class: 'wk', tabindex: '0', title: 'Week of ' + shortDay(w.week) + ': ' + w.intl + ' international, ' + w.india + ' India' });
      var stack = h('div', { class: 'stack' });
      stack.style.setProperty('--h', (100 * (w.india + w.intl) / max).toFixed(1) + '%');
      if (w.india) { var a = h('span', { class: 'seg s2' }); a.style.setProperty('--n', String(w.india)); add(stack, a); }
      if (w.intl) { var b = h('span', { class: 'seg s1' }); b.style.setProperty('--n', String(w.intl)); add(stack, b); }
      add(col, [h('div', { class: 'area' }, stack), h('span', { class: 'x', text: shortDay(w.week) })]);
      add(plot, col);
    });
    var tb = h('tbody');
    weeks.forEach(function (w) { add(tb, h('tr', null, h('td', { text: shortDay(w.week) }), h('td', { text: String(w.intl) }), h('td', { text: String(w.india) }), h('td', { text: String(w.intl + w.india) }))); });
    return h('div', { class: 'box' }, h('h3', { text: 'Orders per week' }),
      h('div', { class: 'legend' }, h('span', { class: 'key s1' }), 'International store', h('span', { class: 'key s2' }), 'India store'),
      h('div', { class: 'wk-wrap' }, h('div', { class: 'y' }, h('span', { text: String(max) }), h('span', { text: '0' })), plot),
      h('details', { class: 'tview' }, h('summary', { text: 'Show as a table' }),
        h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', { text: 'Week of' }), h('th', { text: 'International' }), h('th', { text: 'India' }), h('th', { text: 'Total' }))), tb))));
  }
  function renderAnalytics(d) {
    var box = $('analytics'), t = d.totals;
    clear(box);
    add(box, h('p', { class: 'muted', text: 'Orders since ' + day(d.since) + ', test orders left out. Values leave out cancelled and returned orders and are before delivery charges.' }));
    add(box, h('section', { class: 'stats' },
      tile('Orders', num(t.orders), t.repeat_orders + ' from customers who ordered before'),
      tile('Value, international', money(t.value_aed, 'AED')),
      tile('Value, India', money(t.value_inr, 'INR')),
      tile('Customers', num(t.customers), t.marketing_yes + ' said yes to offers'),
      tile('Visits before ordering', num(d.visits_before_order, 1), 'median, website orders'),
      tile('Days from first visit', num(d.days_first_visit_to_order, 1), 'median, to the order'),
      tile('Hours to first reply', num(d.hours_to_contact, 1), d.contact_within_24h == null ? 'median' : Math.round(100 * d.contact_within_24h) + '% answered within 24 hours')));
    add(box, h('p', { class: 'muted', text: t.web_with_history + ' of ' + t.web_orders + ' website orders came with a visit history. The rest came from browsers that block it, visitors who declined cookies, or before 16 Dec 2026, so the visit figures describe those ' + t.web_with_history + ' only.' }));
    add(box, weekChart(d.weeks || []));
    var grid = h('div', { class: 'agrid' });
    var vt = function (r) { return r.orders + (r.orders === 1 ? ' order' : ' orders'); };
    add(grid, bars('Where orders came from', d.sources || [], vt));
    add(grid, bars('Country', d.countries || [], vt));
    add(grid, bars('Product', d.products || [], vt, 'Buyers who opened its page first', function (r) { return String(r.viewed_by_buyers); },
      function (r) { return r.viewed_by_buyers ? r.viewed_by_buyers + (r.viewed_by_buyers === 1 ? ' buyer' : ' buyers') + ' opened its page before ordering' : ''; }));
    var stages = Object.keys(STAGE).map(function (k) { return { key: STAGE[k], orders: (d.funnel || {})[k] || 0 }; });
    add(grid, bars('Where orders are now', stages, vt));
    add(box, grid);
    var tb = h('tbody');
    ['high', 'medium', 'low'].forEach(function (k) {
      var l = (d.trust || {})[k] || { orders: 0, cancelled: 0 };
      add(tb, h('tr', null, h('td', null, h('span', { class: 'trust ' + k, text: TRUST[k] })), h('td', { text: String(l.orders) }), h('td', { text: String(l.cancelled) }), h('td', { text: pct(l.cancelled, l.orders) })));
    });
    add(box, h('div', { class: 'box' }, h('h3', { text: 'Trust check against what happened' }),
      h('p', { class: 'muted', text: 'If low orders are not cancelled more often than high ones, the rules need changing. Look again once there are 50 or more orders.' }),
      h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', { text: 'Trust' }), h('th', { text: 'Orders' }), h('th', { text: 'Cancelled or returned' }), h('th', { text: 'Rate' }))), tb))));
    add(box, h('div', { class: 'box' }, h('h3', { text: 'Every visitor, not only buyers' }),
      h('p', { text: 'This tab counts orders and the people who placed them. Visits, page views, returning visitors and search terms for the whole site are already counted by these, so they are not copied here:' }),
      h('div', { class: 'actions' },
        h('a', { class: 'btn small', href: 'https://analytics.google.com/', target: '_blank', rel: 'noopener', text: 'Google Analytics' }),
        h('a', { class: 'btn small', href: 'https://dash.cloudflare.com/?to=/:account/web-analytics', target: '_blank', rel: 'noopener', text: 'Cloudflare Web Analytics' }),
        h('a', { class: 'btn small', href: 'https://search.google.com/search-console', target: '_blank', rel: 'noopener', text: 'Search Console' }))));
  }

  /* ---------- team ---------- */
  // sent:<people> / failed:<reason> / empty when alerts were off.
  function alertText(o) {
    var st = String(o.alert_status || '');
    if (st.indexOf('sent:') === 0) {
      var n = Number(st.slice(5));
      return h('span', { text: 'Sent to ' + n + (n === 1 ? ' person' : ' people') + (o.alert_at ? ', ' + when(o.alert_at) : '') });
    }
    if (st.indexOf('failed:') === 0) return h('span', { class: 'alert-bad', text: 'Did not send (' + st.slice(7) + '). Check the Team page.' });
    return h('span', { class: 'muted', text: 'Not sent: alerts were off' });
  }
  // A website order whose alert failed is one nobody may have seen.
  function paintAlertWarn() {
    var w = $('alert-warn');
    if (!w) return;
    var web = S.orders.filter(function (o) { return o.source === 'web' && o.alert_at; })
      .sort(function (a, b) { return a.alert_at < b.alert_at ? 1 : -1; });
    var last = web[0];
    w.hidden = !(last && String(last.alert_status).indexOf('failed:') === 0);
    if (!w.hidden) w.textContent = 'The email alert for ' + last.id + ' did not send. Orders still arrive here, but nobody was emailed. ' +
      (S.me.role === 'owner' ? 'Send a test alert on the Team page to check the key.' : 'Tell the Owner.');
  }

  function renderAlerts() {
    var box = $('alerts-box');
    if (!box) return;
    clear(box);
    var on = !!S.me.alerts;
    var btn = h('button', { type: 'button', class: 'btn small', text: 'Send me a test alert', disabled: !on });
    btn.addEventListener('click', function () {
      btn.disabled = true;
      api('POST', '/api/admin/alerts/test', {}).then(function (d) { toast('Test alert sent to ' + d.to + '. Check that inbox.'); })
        .catch(function (e) { toast(e.message, true); })
        .then(function () { btn.disabled = false; });
    });
    add(box, [h('h3', { text: 'Email alerts' }),
      h('p', { text: on ? 'On. Every active person below gets one email for each website order, with a link that opens it here.'
        : 'Off. Alerts start once the ZeptoMail key (ZEPTOMAIL_TOKEN) is added to the Worker in Cloudflare.' }),
      h('div', { class: 'actions' }, btn)]);
  }

  function loadTeam() {
    renderAlerts();
    return api('GET', '/api/admin/staff').then(renderTeam).catch(function (e) { toast(e.message, true); });
  }
  function renderTeam(d) {
    var body = $('team-body');
    clear(body);
    (d.staff || []).forEach(function (p) {
      var self = p.email === S.me.email;
      var role = h('select', { 'aria-label': 'Role for ' + p.name, disabled: self }, h('option', { value: 'staff', text: 'Staff' }), h('option', { value: 'owner', text: 'Owner' }));
      role.value = p.role;
      role.addEventListener('change', function () { changePerson(p.email, { role: role.value }); });
      var on = p.active === 1;
      add(body, h('tr', null,
        h('td', { text: p.name }), h('td', { text: p.email }), h('td', null, role),
        h('td', null, self ? h('span', { class: 'muted', text: 'You' }) : h('button', { type: 'button', class: 'btn small' + (on ? ' danger' : ''), text: on ? 'Switch off' : 'Switch on',
          onclick: function () { changePerson(p.email, { active: !on }); } })),
        h('td', { text: p.last_seen ? when(p.last_seen) : 'Never' }),
        h('td', { text: day(p.added_at) })));
    });
  }
  function changePerson(email, body) {
    api('PATCH', '/api/admin/staff/' + encodeURIComponent(email), body).then(function (d) { renderTeam(d); toast('Saved'); })
      .catch(function (e) { toast(e.message, true); loadTeam(); });
  }
  $('team-add').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, body = { name: f.name.value.trim(), email: f.email.value.trim(), role: f.role.value };
    ['name', 'email'].forEach(function (k) { f[k].classList.remove('bad'); });
    api('POST', '/api/admin/staff', body).then(function (d) {
      renderTeam(d); f.reset(); toast(body.email + ' added. They can sign in now.');
    }).catch(function (err) {
      (err.data && err.data.fields || []).forEach(function (k) { if (f[k]) f[k].classList.add('bad'); });
      toast(err.message, true);
    });
  });

  /* ---------- views and search ---------- */
  function setView(v) {
    S.view = v;
    Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) { b.setAttribute('aria-selected', b.getAttribute('data-view') === v ? 'true' : 'false'); });
    $('view-board').hidden = v !== 'board';
    $('view-list').hidden = v !== 'list';
    $('view-team').hidden = v !== 'team';
    $('view-customers').hidden = v !== 'customers';
    $('view-analytics').hidden = v !== 'analytics';
    $('stats').hidden = v !== 'board' && v !== 'list';
    $('search').hidden = v === 'team' || v === 'analytics';
    $('search').placeholder = v === 'customers' ? 'Search name, phone, email or city' : 'Search order ID, name, phone or city';
    if (v === 'team') loadTeam();
    else if (v === 'analytics') loadAnalytics();
    else if (v === 'customers') { renderCustomers(); loadCustomers(); }
    else render();
  }
  Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) {
    b.addEventListener('click', function () { setView(b.getAttribute('data-view')); });
  });
  $('search').addEventListener('input', function () { S.q = this.value.trim(); render(); });
  $('f-stage').addEventListener('change', renderList);
  $('f-pay').addEventListener('change', renderList);
  $('f-mkt').addEventListener('change', renderCustomers);
  $('f-cust').addEventListener('change', renderCustomers);
  $('refresh').addEventListener('click', function () {
    if (S.view === 'customers') { loadCustomers().then(function () { toast('Up to date'); }); return; }
    if (S.view === 'analytics') { loadAnalytics(); return; }
    if (S.view === 'team') { loadTeam(); return; }
    load(false).then(function (n) { if (n === 0) toast('Up to date'); });
  });

  start();
})();
