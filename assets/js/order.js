/* Saffron of Kashmir: the order form at /order/ (run guide P2-09).

   Loaded on that page only, after main.js, whose hooks it uses:
   window.sokRef (first and last touch refs), window.sokGeo (country) and
   window.sokReprice (currency conversion). The Worker's POST /api/order
   checks every field again and sets the price; nothing here is trusted. */
(function () {
  'use strict';

  var form = document.getElementById('sok-order');
  if (!form) return;
  var done = document.getElementById('sok-order-done');
  var alertBox = document.getElementById('of-alert');
  var submit = form.querySelector('.of-submit');
  var estimateWrap = form.querySelector('.of-estimate');
  var estimate = document.getElementById('of-estimate');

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

  // Preselect the product from ?product=<id>, as the product pages link it.
  try {
    var want = new URLSearchParams(location.search).get('product');
    if (want && el('product').querySelector('option[value="' + want.replace(/[^a-z0-9-]/gi, '') + '"]')) {
      el('product').value = want;
    }
  } catch (e) { /* old browser: the visitor picks it */ }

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

  function qty() {
    var n = parseInt(el('quantity').value, 10);
    return isNaN(n) ? 0 : n;
  }

  function syncEstimate() {
    var opt = el('product').selectedOptions && el('product').selectedOptions[0];
    var q = qty();
    var max = parseInt(el('quantity').max, 10) || 20;
    if (!opt || !opt.value || q < 1 || q > max) { show(estimateWrap, false); return; }
    var unit = parseFloat(opt.getAttribute('data-unit-price'));
    var inr = parseFloat(opt.getAttribute('data-unit-inr'));
    // Delivery in India is priced in rupees by the India rule, as the Worker
    // prices it. Without data-price, main.js leaves the figure alone.
    if (el('country').value === 'IN' && !isNaN(inr)) {
      estimate.removeAttribute('data-price');
      estimate.removeAttribute('data-price-inr');
      estimate.textContent = fmt(inr * q, 'INR');
      show(estimateWrap, true);
      return;
    }
    estimate.setAttribute('data-price', String(Math.round(unit * q * 1000) / 1000));
    estimate.removeAttribute('data-price-inr');
    estimate.textContent = 'AED ' + (Math.round(unit * q * 100) / 100);
    if (window.sokReprice) window.sokReprice();
    show(estimateWrap, true);
  }

  el('country').addEventListener('change', function () { syncFields(); syncEstimate(); });
  el('product').addEventListener('change', syncEstimate);
  el('quantity').addEventListener('input', syncEstimate);
  var curr = document.getElementById('sok-curr');
  if (curr) curr.addEventListener('change', function () { setTimeout(syncEstimate, 0); });
  syncFields();
  syncEstimate();

  // Quick checks before sending, mirroring the Worker's. The Worker's answer
  // is the one that counts; these only save a round trip.
  function localErrors(v) {
    var e = {};
    if (!v.product) e.product = 'Choose a product.';
    if (!(v.quantity >= 1 && v.quantity <= (parseInt(el('quantity').max, 10) || 20))) e.quantity = 'Choose a quantity from 1 to ' + (el('quantity').max || 20) + '.';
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
      product: el('product').value,
      quantity: qty(),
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
      if (!first) first = el(k) || (k === 'contact_pref' ? form.querySelector('input[name="contact_pref"]') : null);
    });
    showAlert('Please check the fields marked below.');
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
    var payload = {
      method: 'order_form',
      product: v.product,
      quantity: v.quantity,
      currency: res.currency,
      value: res.total
    };
    var send = function (country) {
      payload.country = country || '';
      if (typeof window.gtag === 'function') window.gtag('event', 'generate_lead', payload);
      // Meta only where the Pixel is running, which in the consent regions
      // means after Accept. No name, phone, email or address goes to either.
      if (typeof window.fbq === 'function' && window.sokPixelOn && window.sokPixelOn()) {
        window.fbq('track', 'Lead', { content_name: v.product, value: res.total, currency: res.currency });
      }
    };
    if (window.sokGeo) window.sokGeo().then(send, function () { send(''); });
    else send('');
  }

  function showDone(v, res) {
    document.getElementById('of-done-id').textContent = res.id;
    document.getElementById('of-done-total').textContent =
      res.quantity + ' x ' + res.product + '. Estimate ' + fmt(res.total, res.currency) + ', plus delivery.';
    // The WhatsApp button carries the order, so the team can find it in the
    // console by its ID. Only the ID, the item and the estimate: the address
    // stays in the console and out of the link. It goes to the line for the
    // delivery country (India deliveries to the India number), and both
    // routed attributes get the same link so a late country lookup cannot
    // swap it back.
    var wa = document.getElementById('of-done-wa');
    var line = wa.getAttribute(v.country === 'IN' ? 'data-wa-in' : 'data-wa-ae') || wa.getAttribute('href') || '';
    var msg = 'Hi! I just placed order ' + res.id + ' on the website: ' + res.quantity + ' x ' + res.product +
      ', estimate ' + fmt(res.total, res.currency) + ' plus delivery.';
    var url = line.split('?')[0] + '?text=' + encodeURIComponent(msg);
    ['href', 'data-wa-in', 'data-wa-ae'].forEach(function (attr) { wa.setAttribute(attr, url); });
    form.hidden = true;
    var alt = form.parentNode.querySelector('.of-alt');
    if (alt) alt.hidden = true;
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
      submit.textContent = 'Send order';
    });
  });
})();
