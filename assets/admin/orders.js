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
  var POLL_MS = 60 * 1000;
  var DELIVERED_DAYS = 30;

  var S = {
    me: null, orders: [], products: {}, late: { newHours: 24, shippedDaysIndia: 5, shippedDaysOther: 8 },
    view: 'board', q: '', mobileStage: 'new', open: null, openEvents: [], names: {}, seen: null,
    sound: false, unseen: 0, timer: null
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
  function total(o) { return money(o.unit_price * o.quantity, o.currency); }
  function item(o) { return o.quantity + ' x ' + (S.products[o.product] || o.product); }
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
      $('loading').hidden = true;
      $('app').hidden = false;
      S.sound = store('sok_ops_sound') === '1';
      paintSound();
      fillStageFilter();
      load(true);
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
      return fresh.length;
      if (S.open) {
        var now = incoming.filter(function (o) { return o.id === S.open.id; })[0];
        if (now && now.version !== S.open.version) openOrder(now.id, true);
      }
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
    if (S.view === 'board') renderBoard();
    if (S.view === 'list') renderList();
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
      h('div', { class: 'row foot' }, h('span', { class: 'total', text: total(o) }), h('span', null, h('span', { class: 'badge ' + pk, text: PAY[pk] }), ' ', h('span', { class: 'muted', text: country(o) }))));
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
        h('td', { text: country(o) })));
    });
    if (!rows.length) add(body, h('tr', null, h('td', { colspan: '8', class: 'muted', text: 'No orders match.' })));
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
      S.open = d.order; S.openEvents = d.events || []; S.names = d.names || {};
      replaceOrder(d.order);
      if (!quiet) render();
      renderDrawer();
      $('backdrop').hidden = false;
      var dr = $('drawer');
      if (dr.hidden) { dr.hidden = false; dr.focus(); }
    }).catch(function (e) { toast(e.message, true); });
  }
  function closeDrawer() {
    S.open = null;
    $('drawer').hidden = true;
    $('backdrop').hidden = true;
  }
  $('backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('drawer').hidden && !$('move-dialog').open) closeDrawer();
  });

  function waLink(o, text) {
    return 'https://wa.me/' + String(o.phone).replace(/[^0-9]/g, '') + '?text=' + encodeURIComponent(text);
  }
  function waTexts(o) {
    var name = first(o.name), prod = S.products[o.product] || o.product;
    var out = [['Order received', 'Hi ' + name + ', this is Saffron of Kashmir. We have your order ' + o.id + ': ' + o.quantity + ' x ' + prod +
      ', ' + total(o) + ' plus delivery. Please confirm your delivery address and how you would like to pay.']];
    if (o.payment_status === 'paid') out.push(['Payment received', 'Hi ' + name + ', we have received your payment for order ' + o.id +
      '. We will send you the tracking number as soon as it ships.']);
    if (o.tracking) out.push(['Shipped', 'Hi ' + name + ', your order ' + o.id + ' has shipped' + (o.courier ? ' with ' + o.courier : '') +
      '. Tracking number: ' + o.tracking + '.']);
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
    var addr = [o.address, [o.city, o.postal_code].filter(Boolean).join(' '), country(o)].filter(Boolean).join('\n');
    var kv = h('dl', { class: 'kv' });
    function row(k, v) { if (v == null || v === '') return; add(kv, [h('dt', { text: k }), h('dd', null, v)]); }
    row('Name', o.name);
    row('Mobile', h('a', { href: 'https://wa.me/' + String(o.phone).replace(/[^0-9]/g, ''), target: '_blank', rel: 'noopener', text: o.phone + ' (WhatsApp)' }));
    row('Email', o.email ? h('a', { href: 'mailto:' + o.email, text: o.email }) : null);
    row('Prefers', o.contact_pref === 'email' ? 'Email' : 'WhatsApp');
    row('Address', addr);
    row('Their note', o.notes);
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Customer' }), kv,
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', text: 'Copy address', onclick: function () {
        var t = o.name + '\n' + addr + '\n' + o.phone;
        (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast('Address copied'); }, function () { toast('Copy did not work in this browser', true); });
      } }))));

    // order
    var kv2 = h('dl', { class: 'kv' });
    add(kv2, [h('dt', { text: 'Item' }), h('dd', { text: item(o) })]);
    add(kv2, [h('dt', { text: 'Estimate' }), h('dd', { text: total(o) + ' (' + money(o.unit_price, o.currency) + ' each), plus delivery' })]);
    if (o.ref_first || o.ref_last) add(kv2, [h('dt', { text: 'Came from' }), h('dd', { text: [o.ref_first, o.ref_last && o.ref_last !== o.ref_first ? 'last ' + o.ref_last : ''].filter(Boolean).join(', ') })]);
    add(body, h('div', { class: 'box' }, h('h3', { text: 'Order' }), kv2));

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

  /* ---------- team ---------- */
  function loadTeam() {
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
    $('stats').hidden = v === 'team';
    if (v === 'team') loadTeam(); else render();
  }
  Array.prototype.forEach.call(document.querySelectorAll('.tabs button'), function (b) {
    b.addEventListener('click', function () { setView(b.getAttribute('data-view')); });
  });
  $('search').addEventListener('input', function () { S.q = this.value.trim(); render(); });
  $('f-stage').addEventListener('change', renderList);
  $('f-pay').addEventListener('change', renderList);
  $('refresh').addEventListener('click', function () { load(false).then(function (n) { if (n === 0) toast('Up to date'); }); });

  start();
})();
