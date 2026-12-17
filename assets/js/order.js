/* Saffron of Kashmir: the checkout at /order/ (run guide P2-09).

   Loaded on that page only, after main.js and cart.js, whose hooks it uses:
   window.sokCart (the cart), window.sokRef (first and last touch refs),
   window.sokGeo (country) and window.sokReprice (currency conversion). The
   Worker's POST /api/order checks every field and line again and sets the
   prices; nothing here is trusted. */
(function () {
  'use strict';

  var form = document.getElementById('sok-order');
  if (!form) return;
  var done = document.getElementById('sok-order-done');
  var alertBox = document.getElementById('of-alert');
  var submit = form.querySelector('.of-submit');
  var estimate = document.getElementById('of-estimate');
  var cart = window.sokCart || null;
  var linesBox = document.getElementById('of-lines');
  var totalsBox = document.getElementById('of-totals');
  var summary = document.getElementById('co-summary');

  function el(id) { return document.getElementById('of-' + id); }
  function fieldBox(name) { return form.querySelector('[data-field="' + name + '"]'); }

  function show(node, on) { if (node) node.hidden = !on; }

  function setError(name, msg) {
    var p = el(name + '-err');
    var input = el(name);
    if (p) { p.textContent = msg || ''; p.hidden = !msg; }
    if (input) {
      if (msg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }

  function clearErrors() {
    form.querySelectorAll('.of-error').forEach(function (p) { p.textContent = ''; p.hidden = true; });
    form.querySelectorAll('[aria-invalid]').forEach(function (n) { n.removeAttribute('aria-invalid'); });
    showAlert('');
  }

  function showAlert(html) {
    alertBox.innerHTML = html;
    alertBox.hidden = !html;
  }

  function waLink(text) {
    var a = form.parentNode.querySelector('.of-alt a');
    return a ? '<a href="' + a.getAttribute('href') + '" target="_blank" rel="noopener" data-wa-pos="order-error">' + text + '</a>' : text;
  }

  // ?product=<id>, from a link made before the cart or opened without
  // cart.js: that product goes into the cart once, unless it is there
  // already, and leaves the address so a reload does not add it again.
  try {
    var params = new URLSearchParams(location.search);
    var want = (params.get('product') || '').replace(/[^a-z0-9-]/gi, '');
    if (want && cart) {
      var have = cart.lines().some(function (l) { return l.id === want; });
      if (!have) cart.add(want, 1);
      params.delete('product');
      var qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
    }
  } catch (e) { /* old browser: the cart is as it was */ }

  // Prefill the country: ?ship=IN from the India store's product pages wins,
  // then the country main.js already worked out, when it is one we list.
  try {
    var ship = (new URLSearchParams(location.search).get('ship') || '').replace(/[^A-Z]/g, '');
    var c = ship || localStorage.getItem('sok_country') || '';
    c = c.replace(/[^A-Z]/g, '');
    if (c && el('country').querySelector('option[value="' + c + '"]')) el('country').value = c;
  } catch (e) { /* private mode */ }

  function radioValue(name) {
    var r = form.querySelector('input[name="' + name + '"]:checked');
    return r ? r.value : '';
  }

  function syncFields() {
    var country = el('country').value;
    var other = country === 'OTHER';
    show(fieldBox('country_other'), other);
    el('country_other').required = other;
    var india = country === 'IN';
    el('postal_code').required = india;
    var pl = fieldBox('postal_code').querySelector('label');
    pl.innerHTML = india ? 'PIN code' : 'PIN or postal code <span class="of-opt">(optional)</span>';
    // State in India, emirate in the UAE: needed there, optional elsewhere.
    // The suggestion list follows the country.
    var uae = country === 'AE';
    var region = el('region');
    if (region) {
      region.required = india || uae;
      region.setAttribute('list', india ? 'of-regions-in' : 'of-regions-ae');
      if (!india && !uae) region.removeAttribute('list');
      fieldBox('region').querySelector('label').innerHTML = india ? 'State' : uae ? 'Emirate'
        : 'State, province or region <span class="of-opt">(optional)</span>';
    }
  }

  // The summary beside the form: the cart's lines, priced for the delivery
  // country as the Worker will price them. India in rupees by the India
  // rule; everywhere else AED, converted by main.js to the header currency.
  function india() {
    var c = el('country').value;
    return c ? c === 'IN' : (cart ? cart.store() === 'in' : false);
  }

  function renderSummary() {
    while (linesBox.firstChild) linesBox.removeChild(linesBox.firstChild);
    if (!cart) {
      linesBox.appendChild(Object.assign(document.createElement('p'), { className: 'co-empty',
        textContent: 'Your cart could not load. Reload the page, or use the WhatsApp link below.' }));
      totalsBox.hidden = true;
      return;
    }
    var list = cart.lines(), inr = india();
    if (!list.length) {
      var p = document.createElement('p');
      p.className = 'co-empty';
      p.appendChild(document.createTextNode('Your cart is empty. '));
      var a = document.createElement('a');
      a.href = cart.productsHref();
      a.textContent = 'Choose your saffron';
      p.appendChild(a);
      p.appendChild(document.createTextNode(' first.'));
      linesBox.appendChild(p);
      totalsBox.hidden = true;
      return;
    }
    var ul = document.createElement('ul');
    ul.className = 'cart-lines';
    list.forEach(function (l) { ul.appendChild(cart.lineRow(l, inr)); });
    linesBox.appendChild(ul);
    var t = cart.totals(list, inr);
    while (estimate.firstChild) estimate.removeChild(estimate.firstChild);
    estimate.appendChild(cart.priceEl(t.aed, t.inr, inr));
    totalsBox.hidden = false;
    setError('items', '');
    if (!inr && window.sokReprice) window.sokReprice();
  }

  el('country').addEventListener('change', function () { syncFields(); renderSummary(); });
  var curr = document.getElementById('sok-curr');
  if (curr) curr.addEventListener('change', function () { setTimeout(renderSummary, 0); });
  if (cart) cart.onChange(renderSummary);
  syncFields();
  renderSummary();

  // GA4's checkout step, once, with product ids and quantities only.
  if (cart && cart.lines().length && typeof window.gtag === 'function') {
    window.gtag('event', 'begin_checkout', { items: cart.lines().map(function (l) { return { item_id: l.id, quantity: l.q }; }) });
  }

  // Quick checks before sending, mirroring the Worker's. The Worker's answer
  // is the one that counts; these only save a round trip.
  function localErrors(v) {
    var e = {};
    if (!v.items.length) e.items = 'Your cart is empty. Add a product first.';
    if (v.name.length < 2) e.name = 'Enter your full name.';
    var ph = v.phone.replace(/[\s().-]/g, '').replace(/^00/, '+');
    if (!/^\+[1-9][0-9]{7,14}$/.test(ph)) e.phone = 'Enter your mobile number with the country code, for example +971 50 123 4567.';
    if (!v.email) e.email = 'Enter your email address. We send your invoice there.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) e.email = 'Enter a valid email address.';
    if (!v.country) e.country = 'Choose the country to deliver to.';
    if (v.country === 'OTHER' && v.country_other.length < 2) e.country_other = 'Enter the country to deliver to.';
    if (v.city.length < 2) e.city = 'Enter your city.';
    if (v.building.length < 1) e.building = 'Enter the flat, villa or house number and the building.';
    if (v.street.length < 2) e.street = 'Enter the street.';
    if (v.area.length < 2) e.area = 'Enter the area or locality.';
    if ((v.country === 'IN' || v.country === 'AE') && v.region.length < 2) e.region = v.country === 'IN' ? 'Enter your state.' : 'Enter your emirate.';
    if (v.country === 'IN' && !/^[1-9][0-9]{5}$/.test(v.postal_code)) e.postal_code = 'Enter the 6-digit PIN code.';
    if (!v.consent) e.consent = 'Tick the box to agree to the privacy policy.';
    return e;
  }

  function values() {
    var tokenField = form.querySelector('[name="cf-turnstile-response"]');
    return {
      items: cart ? cart.lines().map(function (l) { return { product: l.id, quantity: l.q }; }) : [],
      name: el('name').value.trim(),
      phone: el('phone').value.trim(),
      email: el('email').value.trim(),
      country: el('country').value,
      country_other: el('country_other').value.trim(),
      city: el('city').value.trim(),
      building: el('building').value.trim(),
      street: el('street').value.trim(),
      area: el('area').value.trim(),
      address2: el('address2').value.trim(),
      region: el('region').value.trim(),
      postal_code: el('postal_code').value.trim(),
      contact_pref: radioValue('contact_pref'),
      notes: el('notes').value.trim(),
      consent: el('consent').checked,
      website: (form.querySelector('[name="website"]') || {}).value || '',
      turnstile: tokenField ? tokenField.value : '',
      ref_first: window.sokRef ? window.sokRef.first() : '',
      ref_last: window.sokRef ? window.sokRef.last() : '',
      // Optional, unticked by default.
      marketing: el('marketing') ? el('marketing').checked : false,
      // The visit history main.js keeps in this browser, if it is allowed to.
      journey: window.sokJourney ? window.sokJourney() : null
    };
  }

  function showErrors(errors) {
    var first = null;
    Object.keys(errors).forEach(function (k) {
      setError(k, errors[k]);
      if (!first) first = k === 'items' ? summary : el(k) || (k === 'contact_pref' ? form.querySelector('input[name="contact_pref"]') : null);
    });
    showAlert(errors.items && Object.keys(errors).length === 1 ? 'Please check your cart.' : 'Please check the fields marked below.');
    if (first && first.focus) first.focus();
  }

  function resetTurnstile() {
    try { if (window.turnstile) window.turnstile.reset(); } catch (e) { /* widget not ready */ }
  }

  function fmt(amount, currency) {
    var dec = currency === 'INR' ? 0 : 2;
    var sym = currency === 'INR' ? '₹' : currency;
    try {
      // "\u20b92,400", as the India store prints it; "AED 130.00" otherwise.
      return sym + (currency === 'INR' ? '' : ' ') + new Intl.NumberFormat('en', { minimumFractionDigits: dec, maximumFractionDigits: dec }).format(amount);
    } catch (e) { return sym + (currency === 'INR' ? '' : ' ') + amount; }
  }

  function track(v, res) {
    var items = res.items || [];
    var payload = {
      method: 'order_form',
      items: items.map(function (l) { return { item_id: l.product, quantity: l.quantity, price: l.unit_price }; }),
      currency: res.currency,
      value: res.total
    };
    var send = function (country) {
      payload.country = country || '';
      if (typeof window.gtag === 'function') window.gtag('event', 'generate_lead', payload);
      // Meta only where the Pixel is running, which in the consent regions
      // means after Accept. No name, phone, email or address goes to either.
      if (typeof window.fbq === 'function' && window.sokPixelOn && window.sokPixelOn()) {
        window.fbq('track', 'Lead', { content_ids: items.map(function (l) { return l.product; }), value: res.total, currency: res.currency });
      }
    };
    if (window.sokGeo) window.sokGeo().then(send, function () { send(''); });
    else send('');
  }

  function itemsText(res) {
    var items = res.items && res.items.length ? res.items : [{ quantity: res.quantity, name: res.product }];
    return items.map(function (l) { return l.quantity + ' x ' + l.name; }).join(', ');
  }

  function showDone(v, res) {
    document.getElementById('of-done-id').textContent = res.id;
    document.getElementById('of-done-total').textContent =
      itemsText(res) + '. Estimate ' + fmt(res.total, res.currency) + ', plus delivery.';
    // The WhatsApp button carries the order, so the team can find it in the
    // console by its ID. Only the ID, the item and the estimate: the address
    // stays in the console and out of the link. It goes to the line for the
    // delivery country (India deliveries to the India number), and both
    // routed attributes get the same link so a late country lookup cannot
    // swap it back.
    var wa = document.getElementById('of-done-wa');
    var line = wa.getAttribute(v.country === 'IN' ? 'data-wa-in' : 'data-wa-ae') || wa.getAttribute('href') || '';
    var msg = 'Hi! I just placed order ' + res.id + ' on the website: ' + itemsText(res) +
      ', estimate ' + fmt(res.total, res.currency) + ' plus delivery.';
    var url = line.split('?')[0] + '?text=' + encodeURIComponent(msg);
    ['href', 'data-wa-in', 'data-wa-ae'].forEach(function (attr) { wa.setAttribute(attr, url); });
    form.hidden = true;
    var alt = form.parentNode.querySelector('.of-alt');
    if (alt) alt.hidden = true;
    // The order is in: the cart starts empty, and the summary goes with it.
    if (cart) cart.clear();
    if (summary) summary.hidden = true;
    done.hidden = false;
    done.focus();
    window.scrollTo({ top: done.getBoundingClientRect().top + window.scrollY - 90 });
  }

  var sending = false;
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (sending) return;
    clearErrors();
    var v = values();
    var errs = localErrors(v);
    if (Object.keys(errs).length) { showErrors(errs); return; }
    if (!v.turnstile) {
      showAlert('Please wait a moment for the security check under the form to finish, then send again.');
      return;
    }
    sending = true;
    submit.disabled = true;
    submit.textContent = 'Sending...';
    fetch('/api/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(v)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) { return { status: r.status, body: body }; });
    }).then(function (out) {
      if (out.status === 201 && out.body && out.body.id) {
        track(v, out.body);
        showDone(v, out.body);
        return;
      }
      resetTurnstile();
      if (out.status === 400 && out.body && out.body.errors) { showErrors(out.body.errors); return; }
      if (out.status === 403 && out.body && out.body.error === 'turnstile') {
        showAlert('The security check did not pass. Please wait for it to refresh under the form and send again.');
        return;
      }
      if (out.status === 503) {
        showAlert('The order form is not taking orders yet. Please ' + waLink('order on WhatsApp') + '.');
        return;
      }
      showAlert('Something went wrong and your order was not sent. Please try again, or ' + waLink('order on WhatsApp') + '.');
    }).catch(function () {
      resetTurnstile();
      showAlert('Your order could not be sent. Check your connection and try again, or ' + waLink('order on WhatsApp') + '.');
    }).then(function () {
      sending = false;
      submit.disabled = false;
      submit.textContent = 'Place order';
    });
  });
})();
