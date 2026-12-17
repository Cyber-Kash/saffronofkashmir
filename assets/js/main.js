/* Saffron of Kashmir — main.js (no libraries, ~2 KB) */
(function () {
  'use strict';

  // Mobile nav toggle
  var toggle = document.querySelector('.nav-toggle');
  var links = document.querySelector('.nav-links');
  if (toggle && links) {
    toggle.addEventListener('click', function () {
      var open = links.classList.toggle('open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // Back to top
  var backTop = document.querySelector('.back-top');
  if (backTop) {
    window.addEventListener('scroll', function () {
      backTop.classList.toggle('show', window.scrollY > 600);
    }, { passive: true });
    backTop.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  // Generic filter bars (products / blog categories)
  document.querySelectorAll('[data-filter-bar]').forEach(function (bar) {
    var targetSel = bar.getAttribute('data-filter-target');
    var items = document.querySelectorAll(targetSel + ' [data-category]');
    // Rendered hidden by templates.js. Shown only when a filter leaves nothing
    // visible, so a category that has just lost its last item explains itself
    // instead of presenting an empty grid.
    var empty = document.querySelector('[data-filter-empty-for="' + targetSel + '"]');

    function apply(f) {
      var shown = 0;
      items.forEach(function (item) {
        var cats = item.getAttribute('data-category').split(' ');
        var on = (f === 'all' || cats.indexOf(f) !== -1);
        item.style.display = on ? '' : 'none';
        if (on) shown++;
      });
      if (empty) empty.hidden = shown > 0;
    }

    bar.addEventListener('click', function (e) {
      var btn = e.target.closest('.filter-btn');
      if (!btn) return;
      bar.querySelectorAll('.filter-btn').forEach(function (b) {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      apply(btn.getAttribute('data-filter'));
    });

    if (empty) {
      empty.addEventListener('click', function (e) {
        if (!e.target.closest('.filter-reset')) return;
        var all = bar.querySelector('.filter-btn[data-filter="all"]');
        if (all) { all.click(); all.focus(); }
      });
    }
  });

  // Order attribution.
  // First touch wins: the source that brought a visitor here is recorded once
  // and never overwritten, so a repeat buyer keeps one ref across sessions.
  // Stores only a source label, landing path, timestamp and random code, in
  // this browser. No IP, no fingerprint, no third-party request.
  var SOK_ATTR = (function () {
    var KEY = 'sok_attr';

    // Extend here. Matched case-insensitively as a substring, first hit wins,
    // against the utm_source value and then the referrer hostname.
    var SOURCE_RULES = [
      ['IG', ['instagram']],
      ['FB', ['facebook', 'fb']],
      ['TT', ['tiktok']],
      ['PN', ['pinterest']],
      ['LI', ['linkedin', 'lnkd.in']],
      ['YT', ['youtube', 'youtu.be']],
      ['TH', ['threads']],
      ['GO', ['google']],
      ['SE', ['bing', 'duckduckgo', 'yahoo']]
    ];

    // Deliberately excludes 0 O 1 I L so a code read aloud is unambiguous.
    var ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

    function lookup(needle) {
      if (!needle) return null;
      var s = String(needle).toLowerCase();
      for (var i = 0; i < SOURCE_RULES.length; i++) {
        var toks = SOURCE_RULES[i][1];
        for (var j = 0; j < toks.length; j++) {
          if (s.indexOf(toks[j]) !== -1) return SOURCE_RULES[i][0];
        }
      }
      return null;
    }

    // The India store redirect (storeScript in templates.js) makes this site
    // the referrer of the page it lands on, so it saves the real referrer as
    // sok_ref0 first. Read once, then cleared.
    var referrer = document.referrer;
    try {
      var saved = sessionStorage.getItem('sok_ref0');
      if (saved !== null) { referrer = saved; sessionStorage.removeItem('sok_ref0'); }
    } catch (e) { /* private mode */ }

    function resolveSource() {
      var utm = null;
      try { utm = new URLSearchParams(location.search).get('utm_source'); } catch (e) { /* ignore */ }
      if (utm) return lookup(utm) || 'RF';            // tagged but unmapped = referral
      var host = '';
      try { host = referrer ? new URL(referrer).hostname : ''; } catch (e) { /* ignore */ }
      if (!host || host === location.hostname) return 'DR';
      return lookup(host) || 'RF';
    }

    // No CSPRNG: omit the ref rather than risk a colliding Math.random code.
    function randomCode(len) {
      if (typeof crypto === 'undefined' || !crypto.getRandomValues) return null;
      var out = '', buf = new Uint8Array(1);
      var limit = 256 - (256 % ALPHABET.length);     // reject above this to stay unbiased
      while (out.length < len) {
        crypto.getRandomValues(buf);
        if (buf[0] >= limit) continue;
        out += ALPHABET.charAt(buf[0] % ALPHABET.length);
      }
      return out;
    }

    function read() {
      try {
        var raw = localStorage.getItem(KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (e) { return null; }
    }

    function init() {
      var existing = read();
      if (existing) return existing;                 // first touch wins
      var src = resolveSource();
      var rec = { src: src, landing: location.pathname, ts: Date.now() };
      var code = randomCode(4);
      if (code) rec.ref = src + '-' + code;
      try { localStorage.setItem(KEY, JSON.stringify(rec)); } catch (e) { /* private mode */ }
      return rec;
    }

    // Append the ref to a wa.me link's message. Idempotent, and rebuilt with
    // encodeURIComponent so encoding matches what templates.js emits.
    function stampLink(a, ref) {
      if (!a || !ref) return false;
      var href = a.getAttribute('href') || '';
      if (href.indexOf('https://wa.me/') !== 0) return false;
      // Links carrying no message of their own (the contact-strip numbers) are
      // left untouched. Stamping them opens WhatsApp with a bare code and no
      // greeting, which reads as a mistake to the customer.
      var q = href.indexOf('?text=');
      if (q === -1) return false;
      var text = '';
      try { text = decodeURIComponent(href.slice(q + 6).replace(/\+/g, '%20')); }
      catch (e) { return false; }
      if (!text) return false;                               // ?text= with nothing after it
      if (text.indexOf('Ref: ' + ref) !== -1) return false;  // already stamped
      a.setAttribute('href', href.slice(0, q) + '?text=' + encodeURIComponent(text + '\n\nRef: ' + ref + lastSuffix));
      return true;
    }

    function stampAll(ref) {
      if (!ref) return 0;
      var n = 0;
      document.querySelectorAll('a[href^="https://wa.me/"]').forEach(function (a) {
        if (stampLink(a, ref)) n++;
      });
      return n;
    }

    var attr = init();

    // Last touch (run guide P2-08). First touch never changes; this records
    // where THIS visit came from, for this browser session only, and only
    // when it came from outside the site (internal navigation reads as DR and
    // leaves it alone). The message carries it only when it differs from the
    // first-touch source, e.g. "Ref: IG-K7QM (last FB)".
    var lastSrc = null;
    try {
      var nowSrc = resolveSource();
      if (nowSrc !== 'DR') sessionStorage.setItem('sok_last', nowSrc);
      lastSrc = sessionStorage.getItem('sok_last');
    } catch (e) { /* private mode */ }
    var lastSuffix = (attr && lastSrc && lastSrc !== attr.src) ? ' (last ' + lastSrc + ')' : '';

    stampAll(attr && attr.ref);

    // Safety net for anything rendered after load. Capture phase, so the href
    // is corrected before the browser acts on the click.
    document.addEventListener('click', function (e) {
      if (!attr || !attr.ref || !e.target.closest) return;
      var a = e.target.closest('a[href^="https://wa.me/"]');
      if (a) stampLink(a, attr.ref);
    }, true);

    return { get: function () { return attr; }, last: function () { return lastSrc; }, stampAll: stampAll };
  })();

  // Read-only hooks for page scripts that load after this file. order.js
  // (run guide P2-09) puts both refs on the order record, as WhatsApp does.
  window.sokRef = {
    first: function () { var a = SOK_ATTR.get(); return (a && a.ref) || ''; },
    last: function () { return SOK_ATTR.last() || ''; }
  };

  // WhatsApp conversion tracking. whatsapp_click stays as it was, because
  // existing reports read it. Run guide P2-08 adds the standard lead events:
  // GA4 generate_lead (method whatsapp) and Meta Lead. Meta's only fires where
  // the Pixel is running, which in the consent regions means after Accept.
  // No name, phone or email goes to either: there is none on the page.
  document.addEventListener('click', function (e) {
    var link = e.target.closest('a[href*="wa.me"]');
    if (!link) return;
    var card = link.closest('article') || link.closest('.card');
    var h3 = card && card.querySelector('h3');
    var attr = SOK_ATTR.get() || {};
    var product = link.getAttribute('data-wa-product') || (h3 ? h3.textContent.trim() : '');
    if (typeof window.fbq === 'function' && window.sokPixelOn && window.sokPixelOn()) {
      window.fbq('track', 'Lead', { content_name: product || 'general' });
    }
    if (typeof gtag !== 'function') return;
    gtag('event', 'generate_lead', {
      method: 'whatsapp',
      product: product,
      ref_first: attr.ref || '',
      ref_last: SOK_ATTR.last() || '',
      page_path: location.pathname,
      position: link.getAttribute('data-wa-pos') || 'other'
    });
    gtag('event', 'whatsapp_click', {
      item: h3 ? h3.textContent.trim() : 'general',   // kept: existing reports depend on it
      ref: attr.ref || '',
      src: attr.src || '',
      product: link.getAttribute('data-wa-product') || (h3 ? h3.textContent.trim() : ''),
      page_path: location.pathname,
      position: link.getAttribute('data-wa-pos') || 'other',
      wa_number: (link.getAttribute('href').match(/wa\.me\/(\d+)/) || [])[1] || ''
    });
  });

  // Social profile click tracking
  document.addEventListener('click', function (e) {
    var link = e.target.closest('a[data-social]');
    if (!link) return;
    if (typeof gtag !== 'function') return;
    gtag('event', 'social_click', {
      platform: link.getAttribute('data-social'),
      page_path: location.pathname
    });
  });

  // The visitor's country, from the site's own Worker (/api/geo, run guide
  // P2-07). Cloudflare already knows it, so no third party sees the visitor's
  // IP address. One request per page at most: the currency switcher and the
  // consent banner share this promise. Resolves to a two-letter code or null.
  var GEO = (function () {
    var p = null;
    return function () {
      if (!p) {
        p = fetch('/api/geo', { credentials: 'omit', cache: 'no-store' })
          .then(function (r) { if (!r.ok) throw new Error('geo ' + r.status); return r.json(); })
          .then(function (d) { return (d && typeof d.country === 'string') ? d.country : null; })
          .catch(function () { return null; });
      }
      return p;
    };
  })();
  window.sokGeo = GEO;   // order.js reports the country with its lead event

  // Currency switcher and WhatsApp routing.
  // One geo lookup serves both. Currency goes to sok_currency, country to
  // sok_country. There is deliberately no second geolocation call.
  (function () {
    var PREF = 'sok_currency';
    var COUNTRY = 'sok_country';
    var sel = document.getElementById('sok-curr');

    var COUNTRY_MAP = {
      // IN maps to AED: India has its own store, so a visitor from India on
      // the international store is having it delivered outside India.
      AE: 'AED', IN: 'AED', US: 'USD', SA: 'SAR', QA: 'QAR', OM: 'OMR',
      GB: 'USD', AU: 'USD', CA: 'USD', PK: 'USD', BD: 'USD',
      NZ: 'USD', SG: 'USD', MY: 'USD', KW: 'AED', BH: 'AED',
      JO: 'USD', EG: 'USD', TR: 'USD', DE: 'USD', FR: 'USD'
    };

    // The only countries routed to the UAE line. Everything else, including GB
    // and US, goes to India. One list drives every path so they cannot disagree.
    var UAE_COUNTRIES = { AE: 1, SA: 1, QA: 1, OM: 1, KW: 1, BH: 1 };

    // Currency choice maps back to a country. USD is absent on purpose: it is
    // the catch-all, so picking it leaves the current routing alone.
    var CURRENCY_COUNTRY = { INR: 'IN', AED: 'AE', SAR: 'SA', QAR: 'QA', OMR: 'OM' };

    // Timezone fallback for when /api/geo fails or cannot tell.
    // Resolves to real country codes so currency and routing both stay correct.
    var TZ_COUNTRY = {
      'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN',
      'Asia/Dubai': 'AE', 'Asia/Riyadh': 'SA', 'Asia/Qatar': 'QA',
      'Asia/Muscat': 'OM', 'Asia/Kuwait': 'KW', 'Asia/Bahrain': 'BH'
    };

    function countryFromTimezone() {
      try {
        return TZ_COUNTRY[Intl.DateTimeFormat().resolvedOptions().timeZone] || null;
      } catch (e) { return null; }
    }

    // Swap every routed WhatsApp href to the number for this country. Links
    // without the data attributes (the per-market ones in the footer and the
    // contact strip) are left alone, so both numbers stay reachable.
    function routeWhatsApp(country) {
      var key = UAE_COUNTRIES[country] ? 'data-wa-ae' : 'data-wa-in';
      var n = 0;
      document.querySelectorAll('a[href*="wa.me"]').forEach(function (a) {
        var url = a.getAttribute(key);
        if (!url) return;
        a.setAttribute('href', url);
        n++;
      });
      // The swap replaces the whole href, which drops the attribution ref.
      // Re-stamp from the record SOK_ATTR already resolved at load.
      var attr = SOK_ATTR.get();
      if (attr && attr.ref) SOK_ATTR.stampAll(attr.ref);
      return n;
    }

    function setCountry(code) {
      if (!code) return;
      try { localStorage.setItem(COUNTRY, code); } catch (e) { /* private mode */ }
      routeWhatsApp(code);
    }

    function getCurrData(code) {
      if (!sel) return null;
      var opt = sel.querySelector('option[value="' + code + '"]');
      if (!opt) return null;
      return {
        code: code,
        rate: parseFloat(opt.dataset.rate),
        symbol: opt.dataset.symbol,
        decimals: parseInt(opt.dataset.decimals, 10),
        markup: parseFloat(opt.dataset.markup || 0)
      };
    }

    function applyRate(code) {
      var curr = getCurrData(code);
      if (!curr) return;
      document.querySelectorAll('[data-price]').forEach(function (el) {
        var aed = parseFloat(el.dataset.price);
        // A fixed India price (data-price-inr, run guide P2-05) wins over the
        // formula when the visitor's currency is INR.
        var fixedInr = code === 'INR' ? parseFloat(el.dataset.priceInr) : NaN;
        var converted = !isNaN(fixedInr) ? fixedInr : aed * curr.rate * (1 + curr.markup / 100);
        var formatted;
        try {
          formatted = new Intl.NumberFormat('en', {
            minimumFractionDigits: curr.decimals,
            maximumFractionDigits: curr.decimals
          }).format(converted);
        } catch (e) {
          formatted = converted.toFixed(curr.decimals);
        }
        el.textContent = curr.symbol + ' ' + formatted;
      });
      sel.value = code;
    }

    // Re-run the conversion after a page script changes a data-price value,
    // so the order form's estimate uses the same rules as every other price.
    window.sokReprice = function () { if (sel) applyRate(sel.value); };

    function setAndSave(code) {
      applyRate(code);
      try { localStorage.setItem(PREF, code); } catch (e) { /* private mode */ }
    }

    function resolved(country) {
      setCountry(country);
      if (sel) setAndSave(COUNTRY_MAP[country] || 'USD');
    }

    function geoDetect() {
      var done = false;
      function fallback() {
        if (done) return;
        done = true;
        var c = countryFromTimezone();
        if (c) resolved(c);          // otherwise fall through to the existing default
      }
      var timer = setTimeout(fallback, 1500);   // /api/geo is same-origin; 1.5 s means it is down
      GEO().then(function (country) {
        if (done) return;
        if (!country) { clearTimeout(timer); fallback(); return; }
        done = true;
        clearTimeout(timer);
        resolved(country);
      });
    }

    var savedCountry = localStorage.getItem(COUNTRY);
    var savedCurr = localStorage.getItem(PREF);
    // A saved currency the switcher no longer offers (INR, before the India
    // store) counts as no choice, so the visitor gets their country's default.
    if (savedCurr && !(sel && sel.querySelector('option[value="' + savedCurr + '"]'))) {
      savedCurr = null;
      try { localStorage.removeItem(PREF); } catch (e) { /* private mode */ }
    }
    if (savedCountry) routeWhatsApp(savedCountry);
    if (savedCurr && sel && sel.querySelector('option[value="' + savedCurr + '"]')) applyRate(savedCurr);
    if (!savedCountry || !savedCurr) geoDetect();

    // Manual override, reusing the control the visitor already has.
    if (sel) {
      sel.addEventListener('change', function () {
        setAndSave(sel.value);
        var c = CURRENCY_COUNTRY[sel.value];
        if (c) setCountry(c);          // USD is unmapped, so it leaves routing as it is
      });
    }
  })();


  // Region stores. The international store is the site at its normal
  // addresses; the India store is under /in/ (templates.js forStore). The
  // visitor's choice is sok_store: "in" or "intl". The head script on
  // international pages handles visitors on India time before the page
  // paints; this module is the /api/geo fallback, keeps the store switch
  // pointing at this page's twin, and on shared pages (blog, recipes,
  // policies, order form) sends store links to the store the visitor chose.
  (function () {
    var KEY = 'sok_store';
    var inStore = document.documentElement.getAttribute('data-store') === 'in';
    var twin = document.querySelector('link[rel="alternate"][hreflang="' + (inStore ? 'x-default' : 'en-IN') + '"]');
    function get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
    function set(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* private mode */ } }
    function path(u) { return String(u).replace(/^https?:\/\/[^/]+/, ''); }
    var choice = get();

    // Shared pages for a visitor who chose the India store: same rules as
    // localiseIn() in templates.js, applied to links only.
    if (!inStore && !twin && choice === 'in') {
      document.querySelectorAll('a[href]').forEach(function (a) {
        var h = a.getAttribute('href');
        if (a.hasAttribute('data-store-switch')) {
          a.setAttribute('href', '/');
          a.setAttribute('data-store-switch', 'intl');
          a.textContent = 'International store';
          return;
        }
        if (h === '/' || /^\/#/.test(h)) a.setAttribute('href', '/in' + h);
        else if (/^\/products(?=$|[#/])/.test(h)) a.setAttribute('href', '/in' + h);
      });
    }

    document.querySelectorAll('a[data-store-switch]').forEach(function (a) {
      if (twin) a.setAttribute('href', path(twin.getAttribute('href')));
      a.addEventListener('click', function () { set(a.getAttribute('data-store-switch')); });
    });

    // First visit with no choice yet: let /api/geo decide, once. India on an
    // international page with a twin moves to it, if the answer comes fast
    // enough that nobody is reading yet. Elsewhere outside the India store the
    // answer is stored, so the question is never asked again. In the India
    // store nothing is stored for non-India answers: an order from abroad
    // delivered in India belongs there.
    if (!choice) {
      var started = Date.now();
      GEO().then(function (country) {
        if (get()) return;
        if (country === 'IN') {
          set('in');
          if (!inStore && twin && Date.now() - started < 2500) {
            try { sessionStorage.setItem('sok_ref0', document.referrer || ''); } catch (e) { /* private mode */ }
            location.replace(path(twin.getAttribute('href')) + location.search + location.hash);
          }
        } else if (country && !inStore) {
          set('intl');
        }
      });
    }
  })();

  // Consent banner (run guide P2-07). The region list and the Pixel id come
  // from window.sokConsent, written into every page by templates.js, so the
  // countries live in one place. GA4 already loaded with Consent Mode
  // defaults; this module records the choice, updates GA4 and starts the
  // Meta Pixel once consent is known to be granted. Outside the listed
  // regions consent is granted at once and no banner shows.
  (function () {
    var cfg = window.sokConsent;
    if (!cfg) return;
    var KEY = 'sok_consent';
    var pixelStarted = false;

    function startPixel() {
      if (pixelStarted || !cfg.fb || typeof window.fbq !== 'function') return;
      pixelStarted = true;
      var s = document.createElement('script');
      s.async = true;
      s.src = 'https://connect.facebook.net/en_US/fbevents.js';
      document.head.appendChild(s);
      window.fbq('init', cfg.fb);
      window.fbq('track', 'PageView');
    }
    // P2-08 reads this to send Lead only where the Pixel is allowed to run.
    window.sokPixelOn = function () { return pixelStarted; };

    function updateGa(state) {
      if (typeof window.gtag !== 'function') return;
      window.gtag('consent', 'update', {
        analytics_storage: state, ad_storage: state, ad_user_data: state, ad_personalization: state
      });
    }

    function choose(state) {
      try { localStorage.setItem(KEY, state); } catch (e) { /* private mode */ }
      // Declining also clears the visit history below, at once.
      if (state === 'denied') { try { localStorage.removeItem('sok_journey'); } catch (e) { /* private mode */ } }
      updateGa(state);
      if (state === 'granted') startPixel();
    }

    function inRegion(country) {
      if (country) return cfg.regions.indexOf(country) !== -1;
      // No country from /api/geo: fall back on the clock. A European time
      // zone gets the banner; anything else is treated as outside the list.
      try { return /^Europe\//.test(Intl.DateTimeFormat().resolvedOptions().timeZone); }
      catch (e) { return false; }
    }

    function showBanner() {
      if (document.querySelector('.sok-consent')) return;
      var box = document.createElement('div');
      box.className = 'sok-consent';
      box.setAttribute('role', 'region');
      box.setAttribute('aria-label', 'Cookie choice');
      box.innerHTML =
        '<p>We use Google Analytics and the Meta Pixel to see which pages help people and to measure our ads. ' +
        'They only set cookies if you accept. <a href="/privacy-policy">Privacy policy</a></p>' +
        '<div class="sok-consent-btns">' +
        '<button type="button" class="btn btn-outline" data-consent="denied">Decline</button>' +
        '<button type="button" class="btn btn-primary" data-consent="granted">Accept</button>' +
        '</div>';
      box.addEventListener('click', function (e) {
        var b = e.target.closest('[data-consent]');
        if (!b) return;
        choose(b.getAttribute('data-consent'));
        box.parentNode.removeChild(box);
      });
      document.body.appendChild(box);
    }

    var forced = /[?&]consent_test=EU\b/.test(location.search);
    var stored = null;
    try { stored = localStorage.getItem(KEY); } catch (e) { /* private mode */ }

    if (forced) { showBanner(); return; }
    if (stored === 'granted') { startPixel(); return; }
    if (stored === 'denied') return;

    GEO().then(function (country) {
      if (inRegion(country)) showBanner();
      else startPixel();   // consent defaults are already granted here; nothing is stored
    });
  })();

  // Visit history (operations console, release 2).
  // When this browser first and last visited, how many visits and pages, and
  // which product pages it opened. It stays in localStorage (sok_journey) and
  // leaves only inside the order form (order.js), so the team can see how a
  // buyer found the product. Nothing is sent on any other page. Off for
  // browsers that send Global Privacy Control; in the consent regions it
  // starts only after Accept, and Decline clears it.
  (function () {
    var KEY = 'sok_journey', IDLE = 30 * 60 * 1000, MAX_PRODUCTS = 30;
    var cfg = window.sokConsent || { regions: [] };

    function gpc() { try { return navigator.globalPrivacyControl === true; } catch (e) { return false; } }
    function consent() { try { return localStorage.getItem('sok_consent'); } catch (e) { return null; } }
    function read() {
      try { var j = JSON.parse(localStorage.getItem(KEY) || 'null'); return j && typeof j === 'object' ? j : null; }
      catch (e) { return null; }
    }
    function clear() { try { localStorage.removeItem(KEY); } catch (e) { /* private mode */ } }

    function record() {
      var now = new Date(), j = read();
      if (!j || j.v !== 1) {
        j = { v: 1, first: now.toISOString(), visits: 0, pages: 0, products: {},
          landing: location.pathname.slice(0, 120) };
      }
      var last = j.last ? Date.parse(j.last) : 0;
      if (!last || now.getTime() - last > IDLE) j.visits += 1;
      j.pages += 1;
      j.last = now.toISOString();
      // Product pages are /products/<id>/ and /in/products/<id>/; the id is
      // the URL slug (tools/check_product_ids.py keeps them equal).
      var m = /^\/(?:in\/)?products\/([a-z0-9-]+)\/?$/.exec(location.pathname);
      if (m && (j.products[m[1]] || Object.keys(j.products).length < MAX_PRODUCTS)) {
        j.products[m[1]] = (j.products[m[1]] || 0) + 1;
      }
      // Touch screens are phones or tablets, split by their shorter side;
      // anything with a mouse is a desktop, whatever its window size.
      var touch = false, side = 0;
      try { touch = window.matchMedia('(pointer: coarse)').matches; } catch (e) { /* old browser */ }
      try { side = Math.min(screen.width, screen.height); } catch (e) { side = window.innerWidth; }
      j.device = !touch ? 'desktop' : side < 600 ? 'phone' : 'tablet';
      j.lang = String(navigator.language || '').slice(0, 15);
      try { localStorage.setItem(KEY, JSON.stringify(j)); } catch (e) { /* private mode or full */ }
    }

    window.sokJourney = function () {
      if (gpc() || consent() === 'denied') return null;
      return read();
    };

    if (gpc() || consent() === 'denied') { clear(); return; }
    if (consent() === 'granted') { record(); return; }
    GEO().then(function (country) {
      var inRegion = country ? cfg.regions.indexOf(country) !== -1 : (function () {
        try { return /^Europe\//.test(Intl.DateTimeFormat().resolvedOptions().timeZone); } catch (e) { return true; }
      })();
      if (!inRegion) record();
    });
  })();

  // First-visit discount overlay
  (function () {
    var el = document.getElementById('sok-overlay');
    if (!el) return;
    var SEEN = 'sok_overlay_seen';
    var DONE = 'sok_overlay_done';
    if (localStorage.getItem(DONE) || sessionStorage.getItem(SEEN)) return;
    function open() {
      el.classList.add('sok-overlay-open');
      var email = el.querySelector('[data-mc-email]');
      if (email) email.focus();
    }
    function close() {
      el.classList.remove('sok-overlay-open');
      sessionStorage.setItem(SEEN, '1');
    }
    // Config is written into the markup by the build from data/site-data.json.
    // Defaults here cover a page built before those keys existed.
    var delayMs = parseInt(el.getAttribute('data-delay'), 10);
    if (isNaN(delayMs)) delayMs = 15000;
    var minWidth = parseInt(el.getAttribute('data-min-width'), 10);
    if (isNaN(minWidth)) minWidth = 768;

    // Read at trigger time, never at load, so a rotate or a resize between the
    // two is respected. Phone-width viewports never open it at all.
    function wideEnough() {
      if (window.matchMedia) return window.matchMedia('(min-width: ' + minWidth + 'px)').matches;
      return (window.innerWidth || document.documentElement.clientWidth || 0) >= minWidth;
    }
    var fired = false;
    function trigger() {
      if (fired) return;
      if (!wideEnough()) return;
      fired = true;
      sessionStorage.setItem(SEEN, '1');
      open();
    }
    setTimeout(trigger, delayMs);   // timer is the only trigger, no scroll listener
    el.querySelector('.sok-overlay-close').addEventListener('click', close);
    el.addEventListener('click', function (e) { if (e.target === el) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    var form = el.querySelector('[data-mc-form]');
    if (!form) return;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var emailEl = form.querySelector('[data-mc-email]');
      var consentEl = form.querySelector('[name="consent"]');
      var msgEl = form.querySelector('.sok-overlay-msg');
      var submitBtn = form.querySelector('[type="submit"]');
      // The form is novalidate so the popup keeps its own messages; check the
      // address here, or an empty or malformed one goes to Mailchimp anyway.
      var email = (emailEl.value || '').trim();
      if (!email || !emailEl.checkValidity()) {
        msgEl.textContent = 'Please enter a valid email address.';
        emailEl.focus();
        return;
      }
      if (!consentEl.checked) { msgEl.textContent = 'Please tick the box to continue.'; consentEl.focus(); return; }
      msgEl.textContent = '';
      submitBtn.disabled = true;
      var url = form.dataset.endpoint.replace('/post?', '/post-json?') +
        '&EMAIL=' + encodeURIComponent(email) + '&c=sokMcCb';
      window.sokMcCb = function (res) {
        if (res.result === 'success') {
          form.style.display = 'none';
          var ok = el.querySelector('.sok-overlay-success');
          if (ok) ok.style.display = '';
          localStorage.setItem(DONE, '1');
          setTimeout(close, 3000);
        } else {
          msgEl.textContent = res.msg ? res.msg.replace(/<[^>]+>/g, '').trim() : 'Something went wrong. Please try again.';
          submitBtn.disabled = false;
        }
      };
      var s = document.createElement('script');
      s.src = url;
      s.onerror = function () {
        msgEl.textContent = 'Connection error. Please try again.';
        submitBtn.disabled = false;
      };
      document.head.appendChild(s);
    });
  })();

  // Print a single recipe: open its details, print, restore
  document.querySelectorAll('.print-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var card = btn.closest('article');
      if (!card) { window.print(); return; }
      var clone = card.cloneNode(true);
      clone.querySelectorAll('details').forEach(function (d) { d.open = true; });
      var win = window.open('', '_blank', 'width=800,height=900');
      if (!win) {
        // A popup blocker returned null. Print the page instead, with this
        // recipe's sections open, then close the ones that were closed.
        var shut = [];
        card.querySelectorAll('details').forEach(function (d) { if (!d.open) { d.open = true; shut.push(d); } });
        window.print();
        shut.forEach(function (d) { d.open = false; });
        return;
      }
      win.document.write('<html><head><title>Recipe | Saffron of Kashmir</title>' +
        '<style>body{font-family:Georgia,serif;max-width:640px;margin:24px auto;padding:0 16px;color:#222;line-height:1.6}' +
        'img,button,.btn,.print-btn,summary{display:none}h3,h4{text-transform:uppercase;font-size:13px;letter-spacing:.06em;color:#A8842F}</style>' +
        '</head><body>' + clone.innerHTML + '</body></html>');
      win.document.close();
      win.focus();
      win.print();
    });
  });

  // Purity checker.
  // The markup is complete and readable before this runs: real radios in real
  // fieldsets, every reasoning string on the page. CSS does the reveal through
  // input:checked, so selecting an option needs no JavaScript either. This adds
  // only what genuinely cannot work without it: the controls and the outcome.
  document.addEventListener('DOMContentLoaded', function () {
    var root = document.querySelector('.checker');
    if (!root) return;
    var form = root.querySelector('.checker-form');
    var result = root.querySelector('.checker-result');
    var controls = root.querySelector('.checker-controls');
    if (!form || !result || !controls) return;

    // Marks the section as enhanced. Until this class lands, CSS keeps every
    // reasoning paragraph visible, which is the no-JS reading.
    root.classList.add('checker-js');
    controls.hidden = false;

    function outcomeFor(signals, total) {
      if (signals.indexOf('indicator') !== -1) return 'indicator';
      if (signals.length < total) return 'inconclusive';
      if (signals.indexOf('inconclusive') !== -1) return 'inconclusive';
      return 'nothing';
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var groups = form.querySelectorAll('fieldset.checker-q');
      var signals = [];
      groups.forEach(function (g) {
        var picked = g.querySelector('input[type="radio"]:checked');
        if (picked) signals.push(picked.getAttribute('data-signal'));
      });

      if (!signals.length) {
        result.innerHTML = '<p class="checker-none">Answer at least one question first.</p>';
        return;
      }

      var key = outcomeFor(signals, groups.length);
      var src = root.querySelector('.checker-outcome[data-outcome="' + key + '"]');
      if (!src) return;

      result.innerHTML = '<div class="checker-verdict" data-outcome="' + key + '">' +
        src.innerHTML + '</div>';

      // Focus moves only on submit, never on selection, so keyboard users are
      // not thrown out of the form while answering.
      var h = result.querySelector('h3');
      if (h) { h.setAttribute('tabindex', '-1'); h.focus(); }
    });

    form.addEventListener('reset', function () {
      result.innerHTML = '';
    });
  });
})();
