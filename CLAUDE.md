# CLAUDE.md — saffronofkashmir.com

Read this fully before touching anything. These rules protect a **live business website**.

---

## What this project is

- A **static website** served by **Cloudflare Workers static assets**. Domain: https://saffronofkashmir.com. It moved off GitHub Pages on 14 Dec 2026. Workers Builds deploys every push to `main`, and every other branch gets its own preview link, locked behind Cloudflare Access.
- **The pages are static. Server code is allowed in one place only:** the Worker in `worker/`, which answers `/api/*` and nothing else (`run_worker_first` in `wrangler.jsonc`). Routes: `/api/geo` (P2-07), `/api/order` (P2-09), and the operations console's `/api/admin/*` (`worker/console.js`), plus a daily cron (`purgeOld` in `orders.js`) that deletes orders past retention and their timeline, blanks order IP addresses older than `IP_DAYS` (90), and deletes customers with no orders and no contact within retention. `worker/orders.js` imports `data/site-data.json` at deploy, so prices and products always come from the JSON, never from the browser.
- **One database, for orders only:** Cloudflare D1, named `sok-orders`, binding `ORDERS` (run guide P2-09). Five tables: `orders`, `order_events` (the order timeline), `staff` (who may use the console), `customers` (one row per phone number, digits with country code, from `normPhone()`) and `customer_events` (the customer timeline; `customer_id` 0 holds console-wide entries such as exports). Migration 003 added the last two and the order columns for the network, visit history, offers tick and import key. Migration 005 added `alert_at` and `alert_status` to `orders`. Migration 006 added `items` (the order's lines as JSON, priced by the Worker) and `total`, for the cart; `product`, `quantity` and `unit_price` still hold the first line, and orders without `items` (older ones, team orders, imports) are read as that one line by `orderLines()` and `orderTotal()` in `worker/orders.js`. Anything that shows or counts an order's products goes through those two, never the columns. Migration 004 added the delivery address in parts (`building`, `street`, `area`, `address2`, `region`) and `customers.region`; `address` still holds the parts joined one per line, so everything that reads it keeps working. `worker/schema.sql` is the current definition. The live database is changed only by the files in `worker/migrations/`, run in order in the D1 console; a schema change is a new migration plus the matching edit to `schema.sql` in the same pull request, and `tools/check_schema.py` fails when they disagree. Run a migration before merging code that needs it, and only migrations the code before it can still run on. Branch preview links use the same database, so a test order on a preview is a real row: delete it afterwards. Order data lives there, never in this repo and never in client-side code. No staff email address goes in the repo either: staff rows are added on the console's Team page, and the first Owner row by hand in the D1 console.
- **Order form secrets and settings:** `TURNSTILE_SECRET` is a Worker secret set by the owner. Until it exists `/api/order` answers 503 and the form tells the customer to use WhatsApp. `data.order` (locked in `tools/locked.json`) holds the public Turnstile site key, the contact promise, the retention period and the country list; `data.order.enabled` decides whether product pages show the "Order now" button. `/order/` is generated either way, with `noindex`, and is kept out of the sitemap and `llms.txt`. The form asks for the address in parts (flat or villa and building, street, area, optional second line, city, state or emirate, postal code) and requires an email address, because invoices go there; the state is required for India and the emirate for the UAE. The Worker still accepts the old single address box when none of the parts are sent, so a page opened before a deploy can still order. `order.js` loads as `order.js?v=N`: raise N whenever the form's fields change. With the form on, ordering goes through the cart everywhere (cards, product pages, header, blog sidebar) and WhatsApp is offered for questions; `/order/` is the checkout. The thank-you screen offers to send the order ID, the items and the estimate on WhatsApp, to the India line for India deliveries and the UAE line otherwise, never the address.
- **The cart (17 Dec 2026)** is `assets/js/cart.js`, loaded on every page while the form is on, after `main.js`. It keeps product ids and quantities in `localStorage` `sok_cart` and nothing else, drops any product no longer in stock, and caps each line at `order.maxQuantity`. Cards say "Add to cart"; product pages have a quantity box, "Add to cart" and "Buy now" (adds it and goes straight to checkout, for the many who buy one tin); the header "Cart" with a count replaces "Order Now" and opens a panel from the right. Each button is also a plain link to `/order/?product=<id>`, and the checkout adds that product once if it is missing, so old links and a page without the script still work. Names, pictures and estimates come from `#sok-catalog`, JSON written into each page by `cartCatalog()` in `templates.js` with the Worker's price rule; on the India copy it reads `__aed` and `__inr`, which `forStore()` keeps because it swaps `price` for rupees. The Worker prices every line again from the data file, so the browser's figures are never stored. The checkout (`order.js?v=4`) shows the cart beside the form in three numbered steps and sends `items`; the Worker still accepts one `product` and `quantity` from a page opened before the cart. GA4 gets `add_to_cart`, `begin_checkout` and `generate_lead` with product ids and quantities only.
- **The operations console** is `/admin/orders/`, a hand-written page (like `admin.html`, not build output) with `assets/admin/orders.js` and `orders.css`: a stage board, a list, an order drawer with the timeline, and an Owner-only Team page. Two locks. Cloudflare Access covers `/admin/*` and `/api/admin/*`, and `worker/access.js` checks the Access token again on every `/api/admin/` call, against `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.jsonc`. Then `worker/console.js` requires the token's email to be an active row in `staff`; its role (`owner` or `staff`) decides what the request may do. The page only hides buttons; the Worker decides. Stage rules live in `checkMove()` in `console.js`, mirrored by `needs()` in `orders.js` only to ask for the right fields first. Every change writes its timeline row in the same D1 batch, guarded on the order's `version`, so a change and its record land together or not at all. The page runs under an enforced content security policy from `_headers` (no inline script or style, nothing from another site), so keep it that way. The console polls every minute and can play a sound.
- **Order alerts by email (17 Dec 2026)** go through Zoho ZeptoMail from `worker/mail.js`, after the order's reply (`ctx.waitUntil`), so a mail problem never slows or loses an order. Off until the owner sets the Worker secret `ZEPTOMAIL_TOKEN`; `ZEPTOMAIL_HOST` in `wrangler.jsonc` names the data centre's API host, `cpaas.zoho.com` for this account (ZeptoMail became Zoho CPaaS in 2026; its agent's SMTP/API tab shows the host), and only `cpaas.zoho.*` and `api.zeptomail.*` are accepted. The domain was verified on 17 Dec 2026 with the TXT record `16124848._domainkey` and the CNAME `bounce-zem` to `cluster89.zeptomail.com`, DNS only. Sender Address Restriction is on in ZeptoMail (Domains), so only `orders@saffronofkashmir.com` may send: any new sender, such as one for invoices, must be added there first or ZeptoMail refuses the email. The first test alert was delivered on 17 Dec 2026. Every active `staff` row gets one email per website order, sent from `orders@saffronofkashmir.com`. The email carries the order ID, every item, the estimate, first name and city and links to `/admin/orders/?order=<id>`; never the phone, email address, street address or IP, because mailboxes keep it past every retention period. The result lands on the order (`alert_at`, `alert_status`: `sent:<n>` or `failed:<reason>`), the console warns when the latest one failed, and the Owner has "Send me a test alert" on the Team page. ZeptoMail is verified with a DKIM TXT record and a bounce CNAME: no MX record, which is never changed on this project. Cloudflare Email Sending was ruled out because it needs MX records.
- **Customers, trust check and analytics (console release 2, 16 Dec 2026)** live in `worker/customers.js`. Every order is linked to a customer by phone number: website orders as they arrive, team orders from the New order dialog, and WhatsApp contacts from the Owner's CSV import (chunks of 50 rows, dry run first, `import_key` keeps an imported order once). The upsert keeps the earliest first contact, never overwrites a name or email staff typed, and treats offers permission one way: a new yes always wins, a no only replaces "not asked", and a staff change needs a note of where the customer said it. The trust score is worked out on every read by `trustScore()`, never stored, and is a guide to which orders to check, never a reason to refuse one. The order IP address reaches the Owner only (`present()`); staff get the city, country and provider Cloudflare reads from it. Analytics (Owner) counts orders and buyers only; visits by everyone stay in Google Analytics and Cloudflare Web Analytics. Exports (Owner) are logged.
- **Two stores, one site (16 Dec 2026).** The site at its normal addresses is the international store: AED, with SAR, QAR, OMR and USD as straight conversions. The India store is under `/in/`: `in/index.html`, `in/products.html` and `in/products/<slug>/index.html`, rendered from `forStore(data, 'in')` and moved under `/in/` by `localiseIn()` in `templates.js`. INR is fixed at build time from `inrFor()`, the one India price rule, which the order form and the Worker also use. INR is NOT on the international switcher, because the India price is set below the exchange rate on purpose. Blog, recipes, policies and `/order/` are shared and have no twin. Each twin pair carries hreflang en, en-IN and x-default. Each twin also has its own `<title>` (`storeTitle()` in `templates.js`): `seo.home.titleIn` and `seo.products.titleIn` when set (editable in the admin's SEO section), otherwise the brand name in the title gains " India"; India saffron tins read "Kashmiri Mongra Kesar" so the title stays within 60 characters. The India twin can also have its own wording for anything Indian buyers search differently (17 Dec 2026, from the India keyword research): `seo.home.descriptionIn` and `seo.products.descriptionIn`, `hero.titleIn` (the home H1), `productsPage.h1In`, `subIn` and `compare.headingIn`, `productsPage.priceFaqIn` (price questions under the size table, with FAQPage data, India only), and per product `h1In`, `titleIn`, `descriptionIn` and `descBodyIn`. Each falls back to the shared field when blank (`inText()` in `templates.js`) and all are in the admin. The visitor's store is `localStorage` `sok_store` (`in` or `intl`): a head script sends India-time visitors on their first visit, and anyone who chose India, to the India twin; `main.js` adds the `/api/geo` fallback, the store switch in the nav, and on shared pages sends store links to the chosen store. A stored `intl` is never redirected, and a visitor from abroad who opens an India link stays there, because delivery in India belongs to the India store.
- **Price tokens (17 Dec 2026).** Copy that states a price writes a token instead of the figure: `{price:<id>}`, `{perGram:<id>}`, `{priceIn:<id>}` (the India price, on any page, for shared pages such as posts), `{price}` and `{perGram}` inside a product's own fields, and `{perGramRange}`, `{perGramFrom}` and `{kgFrom}` across the saffron tins. `fillPrices()` in `templates.js` fills them in `renderAll()`, once per store and from the raw data for the India copy, so `forStore()` never converts a figure already filled in. A token naming no product throws, so `node build.js` and the admin publish (`validate()`) stop instead of printing it; the admin preview fills them too. Use tokens for any new price in copy: the India prices changed three times in December 2026 and a typed figure goes stale silently. The older copy that writes "AED 65" and relies on `forStore()` to swap it for the India price still works and was left as it was.
- **Recipe pages (17 Dec 2026).** A recipe with a `pageSlug` has its own page at `recipes/<slug>/index.html` (`renderRecipePage()`), with its full method, Recipe data, extra sections (`pageSections`), questions (`pageFaq`, FAQPage data) and product links (`pageProducts`, names only, because the page is shared by both stores). Its card on `/recipes` then links to it, and its Recipe data and method leave `/recipes`, which lists the pages in an ItemList: one page per recipe, never both. Recipes without a `pageSlug` (Machboos) stay in full on `/recipes`. A product's `recipe` field (a recipe id) swaps its "Saffron recipes" link for that recipe's page. Recipe pages are shared, like the blog: no India twin. NEVER create `recipes/index.html`: `/recipes` is the file `recipes.html`, and `_redirects` sends `/recipes/` to it.
- **Secrets never go in a file.** API keys and similar values are Worker secrets that the owner sets in the Cloudflare dashboard. Nothing in this repo may contain one.
- **IndexNow (17 Dec 2026).** After every change reaches `main`, `.github/workflows/indexnow.yml` sends the pages that changed to IndexNow (Bing, Yandex, Seznam, Naver, Yep), once `tools/indexnow.py wait-live` sees the new version on the live site. It runs on a push to `main` (a merged pull request) and when "Publish content" succeeds on `content` (an admin publish, which moves `main` with GITHUB_TOKEN and so starts no push workflows). Only sitemap addresses are sent, so noindex pages never are; pages that leave the sitemap are sent too. Cloudflare's Crawler Hints are also on, but they fire on cache signals and these pages are never cached, so they only ever sent images. The key files `154b4940bdda41ea9a8543ae95ac4f23.txt` (this workflow) and `29a3c960e4594c82b83bb6ac0ba1cdc2.txt` (the OpenSEO project) must stay at the root and out of `.assetsignore`; they are public by design. The workflow is not a required check and must not become one.
- **Hosting config lives in the repo root:** `wrangler.jsonc` (the Worker), `.assetsignore` (files never served), `_redirects` (every redirect) and `_headers` (security headers). Change them through a pull request like any other file.
- All content lives in ONE file: `data/site-data.json` — the **single source of truth**.
- `assets/admin/templates.js` turns that JSON into the site's HTML (pure functions: data → HTML strings).
- `build.js` regenerates all output files from the JSON + templates. Run with `node build.js`.
- `admin.html` + `assets/admin/admin.js` are a **browser-only** editor: it edits the JSON and commits the regenerated pages to GitHub via the GitHub API.
- **The panel commits to `content`, never to `main`.** A workflow runs every check on that push and only then fast-forwards `main`, which is what Workers Builds deploys. `main` carries a ruleset requiring the `verify` check, so a direct push from a browser is refused and always will be. The full model, and the one constraint it rests on, is in `docs/infrastructure.md` section 7.
- If an older handoff document and the live `data/site-data.json` disagree on any value, **the JSON wins.**

---

## Repository layout

```
saffronofkashmir/
├── data/
│   └── site-data.json          ← single source of truth (ALL content lives here)
├── assets/
│   ├── admin/
│   │   ├── templates.js        ← pure render functions (UMD, runs in Node + browser)
│   │   └── admin.js            ← browser-only admin panel logic
│   ├── js/
│   │   ├── main.js             ← runtime JS for the live site (no libraries, ~17 KB)
│   │   ├── cart.js             ← the cart, on every page while the order form is on
│   │   └── order.js            ← the checkout at /order/
│   └── css/
│       └── style.css           ← single stylesheet, no frameworks
├── admin.html                  ← browser-only admin panel (noindex)
├── build.js                    ← Node build script
├── robots.txt                  ← Disallows /admin.html, /assets/admin/, /data/
├── llms.txt                    ← generated by build (llms.txt spec)
├── sitemap.xml                 ← generated by build
├── index.html                  ← generated by build — DO NOT hand-edit
├── products.html               ← generated by build — DO NOT hand-edit
├── recipes.html                ← generated by build — DO NOT hand-edit
├── blogs.html                  ← generated by build — DO NOT hand-edit
├── 404.html                    ← generated by build — DO NOT hand-edit
├── privacy-policy.html         ← generated by build — DO NOT hand-edit
└── products/                   ← generated by build — DO NOT hand-edit
    └── <product-slug>/index.html   one per product, slug from productSlug(p)
```

**The build writes 33 files, not 6.** `renderAll` emits, as of 22 Sep 2026:
five top-level pages (`index`, `products`, `recipes`, `blogs`, `404`), the five
policy pages (`privacy-policy`, `terms`, `shipping-policy`, `returns-policy`,
`accessibility`),
one `products/<slug>/index.html` per product (currently six), one
`blog/<slug>/index.html` per published post (currently 14), plus `sitemap.xml`,
`llms.txt` and `build-id.json`. That is 30 HTML pages and three other files.
`build.js` also rewrites `assets/admin/templates.js` with a fresh build id, so
34 files change on a build, but only 33 are generated output.

These counts move whenever a post is published or retired. They went stale once
already, in the Phase 3 retirements. Do not quote them from here: every check
prints its own total and that is the live figure.

The product subpage slug comes from `productSlug(p)`, built from `baseName`
+ `size` with whitespace stripped. The post slug comes from `postSlug(p)`, which
is `slugify(p.id)`. Editing either source field moves a live URL. Check first.

**Posts used to be fragments and are not any more.** Until 29 Aug 2026 every post
rendered inside a `<details>` block on `blogs.html` and was addressed as
`/blogs#<id>`. Each post now has its own page at `/blog/<slug>/` and `blogs.html`
is an excerpt index. **The `id="<slug>"` attribute is deliberately retained on
each index card** so old `/blogs#<id>` links still land in the right place. Do not
remove those ids, and do not try to add edge redirects for them: a URL fragment
is never sent to the server, so Cloudflare cannot see or redirect it. The index
card is the only redirect that can exist.

**Drafts.** A post with `draft: true` is written but not published. `livePosts()`
in `templates.js` is the single gate, used by the page-emission loop, the index
cards, the index JSON-LD, the sitemap and `llms.txt`. Add any new consumer to
that helper rather than filtering again.

`/products` (the file) and `/products/` (the directory) coexist. The Worker
serves the file, because `html_handling` is `auto-trailing-slash`, and
`/products/` redirects to `/products`. NEVER create `products/index.html`, and for the same reason NEVER create `recipes/index.html`.
The same holds for `admin.html` and the `admin/` folder: NEVER create `admin/index.html`.
`order/index.html`, the India store under `in/` and the recipe pages under `recipes/` are generated pages outside the root. The check scripts list them by folder (`products`, `blog`, `recipes`) or by name, so a new single-folder page must be added to `pages()` in `tools/check_jsonld.py` and `tools/parity_check.py` and to `generated_files()` in `tools/check_output.py`, or it goes unchecked.

---

## How a change must flow (follow this every time)

- **Content change** → edit `data/site-data.json` → `node build.js` → review diff.
- **Markup / page-output change** → edit `assets/admin/templates.js` → `node build.js` → review diff.
- **New editable field in the admin** → you MUST edit BOTH files:
  - `templates.js` so the field actually appears on the live site, AND
  - `admin.js` so it can be edited.
  - A field added only to `admin.js` saves into the JSON and is **invisible on the site**. This is the single most common mistake on this project. Do not make it.
- **NEVER hand-edit the generated HTML files** (`index.html`, `products.html`, `recipes.html`, `blogs.html`, `404.html`, `sitemap.xml`, `llms.txt`, `privacy-policy.html`). They are build output and will be overwritten.

---

## The publish path is version-guarded — do not weaken this

On 29 Aug 2026 three admin publishes silently reverted 14 generated files.
The panel's browser had a `templates.js` cached from before the policy pages
and the blog restructure, so publishing regenerated the site with old
templates: `sitemap.xml` fell from 27 URLs to 11 and every blog post and policy
page was orphaned for about a day. Nothing failed loudly. Two mechanisms now
prevent it, and both must stay.

1. **`build.js` stamps a build id into `templates.js`** on every build. The id
   is the sha256 of **both panel scripts, `templates.js` and `admin.js`**, each
   with its `var BUILD_ID = '...'` line normalised out and line endings
   normalised to LF, truncated to 12 hex. Both files are hashed because
   `admin.html` loads both under `?v=`; hashing `templates.js` alone meant an
   `admin.js`-only change did not move the URL and a cached `admin.js` kept
   being served. It is idempotent, so a no-op rebuild does not churn it, and it
   is identical on Windows and Linux checkouts. `renderAll` emits it as
   `build-id.json`. Only `templates.js` carries the stamp, because that is the
   file the panel reads `BUILD_ID` from.
2. **`admin.html` loads its scripts as `templates.js?v=<build id>`**, after
   fetching `build-id.json` with `cache: 'no-store'`. A stale cached copy can
   no longer be served, because the URL changes whenever the templates change.
3. **`admin.js` blocks the publish on a version mismatch.** Before committing,
   `templatesAreCurrent()` compares `SOKTemplates.BUILD_ID` against the live
   `build-id.json`. Different means the site was rebuilt after the panel
   opened; the publish is refused with a message naming both ids.

4. **`admin.js` also blocks the publish when the DATA moved.** The build id
   covers templates only. The other half of the 29 Aug mechanism is a panel
   holding an older `data/site-data.json` and publishing its own snapshot over
   the current one. `dataIsCurrent()` compares the blob sha of the file the
   panel loaded (`S.dataSha`, recorded by `connect()` and `reloadFromGitHub()`)
   against the sha on the branch at publish time, and refuses on a mismatch,
   naming both.

   Nothing downstream catches that class of revert. A stale-data publish is
   internally consistent: the data and the pages regenerated from it agree, so
   the output-drift check and every script in `tools/` pass. `publishAtomic`
   commits with `parent` = the current head and `force: false`, so no history is
   lost; the content is simply reverted by a legitimate fast-forward.

5. **A localStorage draft records the sha it was edited on top of.** Drafts can
   sit for weeks. A draft written before this field existed restores with
   `S.dataSha = null`, and that fails CLOSED: the panel cannot tell whether
   publishing it would revert someone else's work, so it refuses and asks for a
   reload. Unknown provenance is a known unknown, not a network blip.

Both guards deliberately do NOT block when the live value cannot be read
(network error, 404, empty). A network problem is not evidence of staleness, and
blocking every publish on a failed fetch would be its own outage. The template
guard also skips on an unstamped `dev` build so a local checkout still works.
The one exception is the null-provenance draft above, which refuses.

**Never** replace either guard with a warning, and never remove the `?v=` from
`admin.html`. Blocking a publish is always preferable to silently reverting the
site.

---

## Hard rules — do not break

1. `templates.js` must stay **dual-environment (UMD)**: pure functions only. No `document`, `window`, `fetch`, DOM, or browser-only APIs inside it. It runs under Node (via `build.js`) AND in the browser (the admin).
2. Every generated page must keep: exactly **one `<h1>`**, valid/parseable **JSON-LD**, correct `canonical` + `og:` tags. `admin.html` keeps its `noindex`. `robots.txt` keeps `Disallow` for `/admin.html`, `/assets/admin/`, `/data/`.
3. Publishing must stay **idempotent and skip-unchanged**. Do not alter that behaviour.
4. **NEVER commit secrets.** No GitHub token, no API keys, no service-account files. The owner's token lives only in their browser.
5. **Never put real images into any package/zip.** Images live in the repo.
6. Apostrophes/quotes: data uses real `'` and `'`; testimonials use curly quotes. Keep them.
7. **NEVER edit `assets/admin/templates.js` or `assets/admin/admin.js` through the GitHub web editor**, or through any route that commits without running `node build.js`. The build id is the hash of both files, and only `build.js` restamps it, so a direct edit to either deploys immediately carrying the OLD `BUILD_ID`. The live `build-id.json` then disagrees with the scripts actually being served, and the pre-publish guard **locks the admin panel out of publishing** until someone rebuilds. Recovery: pull, run `node build.js`, commit the restamped `templates.js` and `build-id.json`, push. CI only catches the drift on the next push, so the lockout can persist for as long as nobody pushes.
8. **No verification guard is trusted until it has been observed failing for the
   reason it exists.** Break the thing it watches, confirm it fails and names the
   fault, restore, confirm it passes. A guard only ever seen green is an
   untested assumption. Every guard in this repo that was never watched fail had
   already stopped working:
   - `node --check` passes on a stray unary plus. The `NaN` bug reached
     production and sat there.
   - The parity script reported the same DIFF count in two different states,
     hiding a real body-copy change.
   - A required status check named a context nothing reports. It gated nothing
     for three weeks, in either direction.
   - The baseline write-guard permitted the write it exists to block, because
     the two paths differed in drive-letter case.
   - The JSON-LD listing in this file checked 3 blocks while the executed script
     checked 27.
   - A `BlogPosting` check tested a top-level `@type` against pages whose JSON-LD
     is a single `@graph`. It matched nothing on all 11 post pages and reported
     no failures, so every page would have passed a check that examined nothing.

   Any check that verifies presence must assert a non-zero match count before
   reporting success. "Found zero problems" and "found zero things to examine"
   must not produce the same output.
9. **No executable lives in documentation.** Anything runnable goes in `tools/`
   under version control. This file points at file paths and never embeds a
   script listing. Both listings that were embedded here drifted from the
   versions actually being run, and prose cannot be diffed against the thing it
   claims to describe.

---
## Writing style — write like a person, not an AI
Applies to ALL copy in data/site-data.json AND any hardcoded text in templates.js.
- NEVER use the em dash (—). Replace with a comma, a full stop, parentheses, or a
  spaced hyphen " - ", chosen to fit the sentence.
- Use plain hyphens for number ranges, not en dashes: write "15-20 servings",
  not "15–20". The en dash (–) is also banned in body copy.
- Avoid AI-tell vocabulary: elevate, unlock, seamless, robust, leverage, delve,
  tapestry, testament to, "navigate the landscape", "in today's world",
  "whether you're X or Y", "not just X, but Y", nestled, curated, artisanal (as filler).
- Straight punctuation only. EXCEPTION: the curly quotes inside customer
  testimonials are real quotes — leave them exactly as written (Hard rule #6).
- Short, concrete sentences in the voice of a Pampore saffron seller, not a brochure.
- Speak to the customer, never about the website. No directions to the page's own
  controls ("the currency picked at the top of the page", "under the form"), no
  explaining what a script does, no telling people to screenshot or write things
  down, and say a thing once: the checkout used to repeat "nothing is charged"
  three times. Field hints say what goes in the field, briefly. `cart_test.py`
  fails if the checkout's old wording comes back.
- Test: read it aloud. If it sounds like marketing copy or a chatbot, rewrite it plainer.
---

## Making a claim — the four principles

These are not style. They are the argumentative standard the blog already holds
itself to, extracted from the copy rather than invented, and written down here
because until 5 Sep 2026 they existed only in the posts. Any page that makes a
claim about the market, about another seller's product, or about our own, must
satisfy all four. They bind an interactive feature that returns a verdict at
least as hard as they bind prose, because a verdict reads as more authoritative
than a paragraph.

**1. Declare the interest before the argument, not after it.** The reader is
told what we sell and what that biases us toward, in the first section, before
the reasoning they are being asked to weigh.

> "We grow saffron in Pampore and we sell it. Any article from us ranking the
> three origins is marketing in a lab coat, so here is where this ends up before
> you read the argument."
> - `origins-compared`

**2. State the limit of our own knowledge.** Where we cannot know something, say
so plainly, including when the admission weakens the page.

> "We are also not claiming to be able to identify anyone else's saffron from a
> distance. We cannot. Nobody can, from a product page. That is exactly why the
> documents matter."
> - `arithmetic-of-origin`

**3. Separate the complaint from the accusation.** Name the narrow thing that is
actually wrong, and say explicitly which broader charge is not being made.

> "We are not saying Iranian saffron is bad. It is not. Much of it is excellent
> and it feeds most of the world. We are saying that a thing sold as Kashmiri
> should be Kashmiri... Those are different complaints and only the second one
> is ours."
> - `arithmetic-of-origin`

**4. Do not resolve an ambiguity in our own favour.** Where sources disagree,
publish the disagreement rather than the reading that flatters us.

> "We are not going to resolve that for you by picking the number that flatters
> us. If you see 190 in one place and 200 in another, that is why."
> - `read-lab-report`

A fifth follows from the four and is worth stating separately: **do not perform
the standard**. A sentence that announces our own honesty is weaker than one
that demonstrates it, and it was cut from `origins-compared` for that reason.
Show the working; do not narrate the virtue.

---
## Verification — run after EVERY change, before committing

```powershell
# 1. Syntax check (PowerShell)
node --check assets/admin/templates.js
node --check assets/admin/admin.js
node --check build.js

# 2. Build
node build.js

# 3. Parity check
python tools/parity_check.py

# 4. JSON-LD check
python tools/check_jsonld.py

# 5. Junk-token check
python tools/check_output.py

# 6. Product id check
python tools/check_product_ids.py

# 7. Figure consistency check
python tools/check_figures.py

# 8. Related-post reference check
python tools/check_related.py

# 9. Purity checker claim check
python tools/check_checker.py

# 10. Database schema check
python tools/check_schema.py
```

**`tools/check_related.py` fails on an invalid `related` reference.** "More from
the blog" used to be `slice(0, 4)` on data-file order, so all thirteen posts
linked to the same four oldest posts while the nine substantial ones had one
internal link each. Each post now carries a curated `related` list, with a
fallback to same category then newest first when one is absent.

It enforces **validity, not presence**: every id must resolve to a post that
exists, no post may list itself, and no reference may point at a draft. A post
with no list is fine, because the fallback already beats what it replaced.
Retiring a post therefore fails the build until every list referencing it is
updated, which is the point. A redirect does not fix an internal link.

`livePosts()` sorts by `dateISO` descending. Nine posts share `2026-08-29`, so
the tiebreak is explicit: same-date posts keep their data-file order. This sets
the `blogs.html` order and the related fallback order. `sitemap.xml`, `llms.txt`
and the page-emission loop are unaffected beyond the order of their entries.

**`tools/check_figures.py` fails when a tracked figure is stated with
different values in different places.** pampore-legacy claimed the growing
area fell to under 2,500 hectares by 2010 while four other posts said 5,707
falling to 3,665 as of 2025, on a site whose credibility argument is that
other people's figures do not add up.

It scans `data/site-data.json`, not generated output, and that is deliberate:
the harvest-diary draft carries the same figures and emits no page, so a
generated-output scan would be blind to a contradiction until the day it was
published. `check_product_ids.py` reads generated output for the opposite
reason. Each check reads whichever representation makes its defect hardest to
miss.

It tracks an explicit list of figures rather than detecting numbers
generically, because prices, tin weights, dates and crocin values legitimately
differ between posts and a check that fires on correct data gets switched off.
The header comment explains how to add a figure.

**`tools/check_product_ids.py` fails when a product's `id` is not the last path
segment of its own URL.** `sku` and `data-wa-product` are both emitted from
`p.id`, and three of six ids had drifted from the product they name (`royal-1g`
on a 2g tin, `honey-250g` on a 500ml jar, `kahwa-50g` on a 100g tin). Nothing
computes from those strings, so nothing broke loudly; they just published wrong
values into Product schema and GA4. Ids are now the URL slug, and this keeps
them that way. It reads generated output rather than recomputing the slug, so it
cannot drift from the real slug logic in `templates.js`.

**Renaming a product id changes its GA4 `data-wa-product` value.** Historical
`whatsapp_click` rows keyed on the old id will not join to the new one. Note the
change date when reading any report that spans it.

**`tools/check_output.py` fails on JavaScript coercion artefacts in generated
output**: `NaN`, `undefined`, `[object Object]`, `Infinity`, `-Infinity` and
`null`. It exists because `node --check` accepts `x + + y` as valid JavaScript,
so the 29 Aug 2026 unary-plus bug shipped `NaNcard` into 15 order buttons and
neither the syntax check, `JSON.parse`, nor the CI output-drift check could see
it. It covers all 33 generated files and runs in the Build check workflow. It
has no allowlist and no bypass: if a page ever legitimately needs one of those
words, change the check deliberately in a reviewable commit.

**A dirty `git status` straight after a build is expected, not a problem.**
`core.autocrlf=true` plus `.gitattributes` `* text=auto` means git checks files
out with CRLF, while `build.js` writes LF. Every generated file therefore looks
modified after a rebuild even when nothing changed. Check with
`git diff --numstat`: an empty result means zero content difference and there is
nothing to commit. Never commit a line-ending-only change.

**The scripts live in `tools/`. The parity BASELINE does not.** Source code
belongs in the repo, where it gets history, diffs and review; both scripts used
to be listings in this file and both drifted from the copies people actually ran.
What must stay out is the baseline: `.nojekyll` publishes underscore-prefixed
directories, so a `_parity_baseline/` of extracted page text would ship as
plain-text duplicate copies of every page, which the "Things you must NOT do"
section forbids. `tools/parity_check.py` refuses to write a baseline inside the
repo. `robots.txt` disallows `/tools/`.

Parity is only meaningful against a baseline captured BEFORE your edits, from a
clean tree. Capture first, edit second, compare third. All 30 generated HTML
pages are covered, not just the five top-level ones. `sitemap.xml`, `llms.txt`
and `build-id.json` are not pages and are not compared.

**What parity does and does not compare.** It compares **visible text plus
`<title>` text**. Tags are stripped whole, so attribute values (`data-wa-pos`,
`meta` content, `href`) and `<script>` contents (including JSON-LD) are **not**
compared. Verify those with targeted greps. A green parity run means no
unintended change to visible copy. It is not evidence that a fix landed.

**A change to an attribute, a heading level, or anything inside a `<script>`
element is invisible to parity and reports zero blocks.** Two changes in
Phase 4 did: mapping `## ` from `h3` to `h2`, and rewriting the Organization
contact points in JSON-LD. Both showed `CHANGED BLOCKS 0` and both were real.
Verify that class of change directly, by reading the emitted markup or schema,
and never read a zero as confirmation.

**A sentence ending on a link renders in parity output with a space before the
full stop, because tags are stripped whole.** That is a false positive rather
than a blind spot: verify against the emitted HTML before treating any spacing
or punctuation difference in parity output as a copy defect.

It reports **every** changed block on a page, not just the first. An earlier
version stopped at the first difference, which hid a real body change on a page
that also had a title change: the run reported the same result before and after
the fix. Blocks come from `difflib` opcodes, so a title change of a different
word count does not cascade into false diffs down the rest of the page.

Parity script: **`tools/parity_check.py`**, in the repo so it gets history and
review. It used to be reproduced as a listing in this file, and drifted: the
listing covered 5 pages while the script people actually ran covered 28, and
nothing could have caught that. Do not paste a copy back in here.

```powershell
python tools/parity_check.py capture    # before editing, from a clean tree
python tools/parity_check.py            # after editing
```

Baselines still live OUTSIDE the repo and the script refuses to write one
inside it. `.nojekyll` publishes underscore-prefixed directories, so a
committed baseline of extracted page text would ship as plain-text duplicates
of every page. The default location is `<system temp>/sok-parity-baseline`;
override with `--baseline DIR`.

**Important:** Intentional new visible content (e.g. a badge, a new nav element) WILL show in the parity diff — that is expected. Read the diff and confirm only your intended text changed.

JSON-LD check: **`tools/check_jsonld.py`**, in the repo for the same reason as
the parity script. Its old listing here checked 3 pages while the copy people
ran checked 28.

```powershell
python tools/check_jsonld.py
```

Covers all 30 generated HTML pages. `404.html` legitimately carries no JSON-LD
and is reported, not failed. Exit is non-zero only when a block is present and
malformed.

The JSON-LD on every page is a single `@graph`, not a bare object. A check that
tests a top-level `@type` matches nothing on any page and reports clean. Walk
`@graph` before asserting on node types.

### `brand`
Core site identity, as it actually is. This sample went stale and said
`Est. 2004`, `foundingYear: "2004"`, three wrong image filenames, an
`instagramUser` field that no longer exists, and an INR line with no markup.
**If this block and `data/site-data.json` disagree, the JSON wins** and this
block is the thing to fix.

```json
{
  "name": "Saffron of Kashmir",
  "tagline": "Pampore, Kashmir",
  "siteUrl": "https://saffronofkashmir.com",
  "logo": "logo-1.webp",
  "favicon": "logoback-1.webp",
  "ogImage": "covercgpt-1.webp",
  "phoneDisplay": "+91 7006 603060",
  "phoneTel": "+917006603060",
  "whatsappNumber": "971522613060",
  "whatsappIndia": "917006603060",
  "whatsappUae": "971522613060",
  "whatsappNumbers": [ ... ],
  "defaultWaText": "Hi! I'd like to order from Saffron of Kashmir.",
  "email": "info@saffronofkashmir.com",
  "social": [ { "name": "Instagram", "url": "..." }, ... ],
  "fssaiNumber": "21026111000535",
  "foundingYear": "2026",
  "harvestYear": "2025",
  "priceValidUntil": "2027-09-01",
  "orgDescription": "...",
  "gaId": "G-9569ES4LBP",
  "fbPixelId": "1140202034977517",
  "baseCurrency": "AED",
  "currencies": {
    "AED": { "name": "UAE Dirham",    "symbol": "AED",   "rate": 1,       "decimals": 2, "markup": 0 },
    "USD": { "name": "US Dollar",     "symbol": "USD",   "rate": 0.2723,  "decimals": 2, "markup": 0 },
    "INR": { "name": "Indian Rupee",  "symbol": "₹",     "rate": 26.02,   "decimals": 0, "markup": -50 },
    "SAR": { "name": "Saudi Riyal",   "symbol": "SAR",   "rate": 1.021,   "decimals": 2, "markup": 0 },
    "QAR": { "name": "Qatari Riyal",  "symbol": "QAR",   "rate": 0.991,   "decimals": 2, "markup": 0 },
    "OMR": { "name": "Omani Rial",    "symbol": "OMR",   "rate": 0.1048,  "decimals": 3, "markup": 0 }
  }
}
```

- `foundingYear` is **2026**, the year the business began selling direct. The
  family has farmed in Pampore for three generations, which is a different
  claim and is made separately in `story.paragraphs[1]`. Do not merge the two.
- `harvestYear` is the **single source** for the harvest year shown on every
  product page. It changes once a year and in one place.
- `fssaiNumber` is **locked** in `tools/locked.json`. It prints in the footer of
  every page as an official registration, so it is changed by a developer
  through a pull request, never from the panel.
- `social` is a list of `{ name, url }`. It replaced a single `instagramUser`
  field. Only the platforms in `SOCIAL_ICONS` in `templates.js` render a footer
  icon; the rest still appear in structured data.
- `rate`: exchange rate from AED (base) to this currency.
- `markup`: percentage applied on top of the rate. `price = aed * rate * (1 + markup/100)`. Positive = mark up (e.g. shipping premium). Negative = mark down (e.g. local market pricing). 0 = pure conversion.
- **INR carries `markup: -50` and that is deliberate.** India is priced at
  roughly half the converted AED price, so a Merchant Center feed built by
  converting AED will be wrong for India by a factor of two. See
  `docs/infrastructure.md` section 8.
- `decimals`: displayed decimal places (OMR uses 3, INR uses 0).
- Prices on the site are stored in AED. All other currencies are converted client-side in `main.js`.

### `seo`
Per-page SEO fields. Keys: `home`, `products`, `recipes`, `blog`. Each has: `title`, `description`, `ogTitle`, `ogDescription`.

### `products` (array, 6 items)
Each product:
```json
{
  "id": "saffron-1g",
  "name": "Mongra Saffron — 1g",
  "category": "saffron",
  "featured": true,
  "status": "available",       // "available" | "out_of_stock" | "coming_soon"
  "sale": null,                // null or { "price": 55, "label": "Save 15%", "until": "2026-12-31" }
  "waText": "Hi! I'd like to order the 1g Mongra Saffron tin.",
  "price": 65,                 // base price in AED
  "unitLabel": "/ tin",
  "image": "tin-1.webp",
  "imageAlt": "...",
  "description": "...",
  "details": [...]
}
```
- `status` controls the badge displayed on cards (Out of Stock / Coming Soon).
- `sale.price` is the discounted AED price; `sale.label` is optional badge text; `sale.until` is ISO date.
- All prices are in AED — the currency switcher converts them client-side.

### `recipes` (array, 6 items)
Each recipe: `id`, `title`, `category`, `description`, `image`, `imageAlt`, `time`, `servings`, `ingredients` (array), `steps` (array), `tips` (string).

### `posts` (array, 5 items)
Each post: `id`, `title`, `category`, `excerpt`, `body` (mini-markdown, `## ` for subheadings, blank lines for paragraphs), `image`, `imageAlt`, `date` (YYYY-MM-DD).

### `faq` (array)
Each item: `question`, `answer` (mini-markdown supported).

### `testimonials` (array)
Each item: `name`, `location`, `text` (curly quotes), `rating` (1–5).

### `home`
Homepage-specific content: `hero` (headline, subheadline, cta, image, imageAlt), `about` (heading, body mini-markdown), `whyUs` (array of {icon, title, text}), `featuredHeading`.

### `footer`
`about` (short blurb), `locationLine`, `bottomRight`.

### `overlay`
First-visit discount popup:
```json
{
  "enabled": true,
  "heading": "Welcome — 10% Off Your First Order",
  "text": "...",
  "discountText": "10% off your first order",
  "buttonLabel": "Claim My Discount",
  "successText": "Thank you! Your discount code is on its way — check your inbox.",
  "image": "",
  "privacyHref": "privacy-policy.html",
  "formEndpoint": "https://saffronofkashmir.us5.list-manage.com/subscribe/post?u=236b4cb10d93993487bd4853a&id=aace8dda1c&f_id=00e8a9e1f0"
}
```
- `enabled: false` = no overlay HTML injected anywhere (zero site impact).
- `formEndpoint` is the Mailchimp embedded form action URL. The honeypot field name is auto-derived from the `u=` and `id=` params.
- Overlay triggers after 4 seconds OR first scroll, whichever comes first. Uses `sessionStorage` (seen this session) and `localStorage` (already subscribed — never show again).

---

## templates.js — key functions

All functions are pure (data → HTML string). No DOM, no fetch, no side effects.

| Function | Purpose |
|---|---|
| `esc(s)` | HTML-escape a value |
| `waUrl(brand, text)` | Build WhatsApp link |
| `inlineMd(brand, s)` | Mini-markdown: `[label](url)`, `**bold**`, `*em*`, `wa:` links |
| `plainMd(s)` | Strip mini-markdown to plain text (for JSON-LD) |
| `bodyToHtml(brand, body)` | Blog body: blank lines → `<p>`, `## ` → `<h3>` |
| `ld(obj)` | Wrap object in `<script type="application/ld+json">` |
| `statusBadge(status)` | Badge HTML for out_of_stock / coming_soon |
| `statusAvailability(status)` | schema.org availability URL |
| `productPriceHtml(p)` | Price HTML with `data-price="<aed>"` attrs for JS conversion |
| `renderOverlayHtml(data)` | Overlay HTML (returns `''` if `!enabled` or no endpoint) |
| `currencySelect(b)` | `<select id="sok-curr">` with options from `brand.currencies` |
| `head(data, page, opts)` | `<head>` block (SEO, GA, FB pixel, JSON-LD) |
| `header(data, current)` | `<body>` open + nav with currency select |
| `footer(data)` | Footer + back-to-top + overlay + `<script src="main.js">` |
| `breadcrumbs(label)` | Breadcrumb nav |
| `renderIndex(data)` | index.html |
| `renderProducts(data)` | products.html |
| `renderRecipes(data)` | recipes.html |
| `renderBlogs(data)` | blogs.html, an excerpt index |
| `renderPostPage(data, p)` | `blog/<slug>/index.html`, one per published post |
| `livePosts(data)` | posts with `draft: true` filtered out. Single gate |
| `blogSidebar(data)` | sidebar shared by the index and every post page |
| `postSlug/postPath/postHref/postUrl` | post URL helpers, mirror the product ones |
| `render404(data)` | 404.html |
| `renderPolicyPage(data, key)` | one policy page, driven by `data.policies[key]` |
| `renderPrivacyPolicy(data)` | thin delegate to `renderPolicyPage(data, 'privacy')` |
| `renderSitemap(data, dateStr)` | sitemap.xml |
| `renderLlms(data)` | llms.txt |
| `renderOrderPage(data)` | `order/index.html`, the order form (P2-09). noindex, not in the sitemap |
| `buyActions(data, pv, pos)` | The buy button on every product card and product page: "Add to cart" on cards, and quantity, "Add to cart" and "Buy now" on the product page (`pos` `detail`), with "Questions? Ask on WhatsApp" under it. While `data.order.enabled` is off, or the product is not in stock, the WhatsApp order or notify button instead. The header "Order Now" and the blog sidebar follow the same switch. `productActions` is the product page's name for it |
| `cartCatalog(data)` | `#sok-catalog` JSON (ids, names, pictures, AED and INR estimates, status) plus the `cart.js` tag, in every page's footer while the form is on |
| `renderAll(data)` | Returns `{ filename: html, ... }` for all pages — both `build.js` and the admin publish loop iterate this |

**Adding a new generated page:** add a `renderXxx(data)` function, add it to `renderAll`'s return object, add it to the public API `return { ... }` at the bottom. `build.js` picks it up automatically.

### Price rendering and currency conversion

`productPriceHtml(p)` renders prices with `data-price="<aed_value>"` on every price `<span>` or `<s>`. Example output:
```html
<div class="p-price">
  <span data-price="65">AED 65</span>
  <span class="unit">/ tin</span>
</div>
```
`main.js` finds all `[data-price]` elements and converts them to the active currency using:
```
converted = aed * rate * (1 + markup / 100)
```
formatted with `Intl.NumberFormat`.

### Currency select in nav

`currencySelect(b)` generates a `<select id="sok-curr">` from `brand.currencies`. Each `<option>` carries `data-rate`, `data-symbol`, `data-decimals`, `data-markup`. JS reads these from the DOM — no global variable needed.

---

## main.js — runtime modules

All wrapped in one IIFE (`(function () { 'use strict'; ... })()`). No libraries.
**17450 bytes as of 5 Sep 2026.** This list went stale once, omitting three modules
entirely; the file itself is the authority, and its own header comment is also
wrong about its size.

Current modules, in source order:

1. **Mobile nav toggle** — `.nav-toggle` ↔ `.nav-links.open`
2. **Back to top** — `.back-top` shows after 600px scroll
3. **Generic filter bars** — `[data-filter-bar]` / `[data-filter-target]` / `[data-category]` for products and blog
4. **Order attribution** — first touch wins: the source that brought a visitor here is recorded once and never overwritten, so a repeat buyer keeps one ref across sessions. Stores a source label, landing path, timestamp and random code in this browser only. No IP, no fingerprint, no third-party request. Stamps the ref onto `wa.me` links that already carry a message, idempotently; links with no message of their own are left alone
5. **WhatsApp conversion tracking** — delegated click on `a[href*="wa.me"]` → `gtag('event', 'whatsapp_click', { item })`
6. **Social profile click tracking**
7. **Currency switcher and WhatsApp routing** — one geo lookup via the site's own `/api/geo` (`worker/index.js`, run guide P2-07) serves both, shared with the consent banner through one promise (`GEO()`). Currency to `localStorage` key `sok_currency`, country to `sok_country`, and deliberately no second geolocation call. Timezone fallback when `/api/geo` fails or cannot tell. Applies `Intl.NumberFormat` to all `[data-price]` elements, and swaps routed WhatsApp hrefs to the number for that country, re-stamping the attribution ref the swap would otherwise drop
8. **Visit history** (console release 2): first and last visit, visits (a new one after 30 minutes idle), pages, product pages opened, landing path, device class and language, in `localStorage` key `sok_journey`. Sent only inside the order form; `worker/customers.js` `cleanJourney()` keeps only those fields. Never runs with Global Privacy Control; in the consent regions it waits for Accept, and Decline deletes it
9. **First-visit discount overlay** — 4 s delay OR first scroll trigger; `sessionStorage` key `sok_overlay_seen`; `localStorage` key `sok_overlay_done`; JSONP Mailchimp submit (endpoint `/post?` → `/post-json?` + `&c=sokMcCb`); ESC + backdrop dismiss. Phone-width viewports never open it
10. **Print a single recipe** — opens its `details`, prints, restores
11. **Consent banner** — for the EU, EEA, UK and Switzerland only. The country list lives once, in `CONSENT_REGIONS` in `templates.js`, written into every page as `window.sokConsent`. GA4 starts with Consent Mode v2 defaults (denied in those regions); the Meta Pixel is only a queue until this module grants consent, then it loads `fbevents.js` and sends PageView. Choice in `localStorage` key `sok_consent`. `?consent_test=EU` forces the banner

`main.js` exposes four read-only hooks for page scripts that load after it: `window.sokRef` (first and last touch refs), `window.sokGeo` (the shared country promise), `window.sokReprice` (re-run the currency conversion) and `window.sokJourney` (the visit history, or null where it may not run). `assets/js/order.js` uses them and loads on `/order/` only. Anything carrying `data-price` has its text rewritten by the conversion, so never put `data-price` on an element whose text is not a price (the order form's `<option>`s use `data-unit-price` for this reason).

### Country → currency mapping (in main.js)
```
AE → AED   IN → AED   US → USD   SA → SAR   QA → QAR   OM → OMR
KW → AED   BH → AED   (all others) → USD
```
IN maps to AED because India has its own store. A visitor from India on the international store is having it delivered elsewhere.

---

## admin.js — sections

The admin panel is a single-page app. `SECTIONS` maps section keys to render functions. The sidenav buttons have `data-sec="<key>"`.

| Section key | Function | Purpose |
|---|---|---|
| `dashboard` | `secDashboard()` | Read-only stats, content QA, quick links to GA/Search Console/PageSpeed |
| `home` | `secHome()` | Homepage hero, about, why-us |
| `products` | `secProducts()` | Product list with status, sale toggle, images |
| `recipes` | `secRecipes()` | Recipe list |
| `posts` | `secPosts()` | Blog post list |
| `faq` | `secFaq()` | FAQ items |
| `testimonials` | `secTestimonials()` | Testimonial items |
| `brand` | `secBrand()` | Brand identity, contact, GA/FB IDs |
| `seo` | `secSeo()` | Per-page SEO titles and descriptions |
| `media` | `secMedia()` | Image upload and browser |
| `settings` | `secSettings()` | GitHub token, repo, branch |
| `overlay` | `secOverlay()` | Discount overlay toggle, content, Mailchimp endpoint |
| `currencies` | `secCurrencies()` | Per-currency exchange rate, price markup %, decimal places |
| `policies` | `secPolicies()` | Terms, returns, shipping and privacy. **Every field is rendered read-only**: the whole `policies` tree is locked in `tools/locked.json` |

### Field builder helpers (in admin.js)
- `f(label, path, opts)` — text/select/checkbox/textarea field; `path` is dot-notation into `S.data`
- `num(label, path, opts)` — number field (wraps `f` with `coerce: 'number'`)
- `imgField(label, path, opts)` — image field with upload button
- `card(icon, title, inner, extra)` — card wrapper
- `A` — alias for `SOKTemplates.esc`

### openPreview map
```js
{
  'index.html': SOKTemplates.renderIndex,
  'products.html': SOKTemplates.renderProducts,
  'recipes.html': SOKTemplates.renderRecipes,
  'blogs.html': SOKTemplates.renderBlogs,
  '404.html': SOKTemplates.render404,
  'privacy-policy.html': SOKTemplates.renderPrivacyPolicy
}
```

---

## Features built to date

| Feature | Files changed | Notes |
|---|---|---|
| Product status badges | `templates.js`, `admin.js`, `data/site-data.json` | `status`: available / out_of_stock / coming_soon |
| Sale / discount pricing | `templates.js`, `admin.js`, `data/site-data.json` | `sale`: { price, label, until } per product |
| WhatsApp click tracking | `main.js` | `gtag('event', 'whatsapp_click')` |
| llms.txt | `templates.js`, `build.js` | Auto-generated from brand + page descriptions |
| Admin Dashboard | `admin.js`, `admin.html` | Stats, content QA, quick links |
| First-visit discount overlay | `templates.js`, `main.js`, `style.css`, `admin.js`, `admin.html`, `data/site-data.json` | Mailchimp JSONP; currently **enabled** |
| Privacy Policy page | `templates.js`, `data/site-data.json`, `sitemap.xml` | Generated page at `/privacy-policy.html` |
| Multi-currency switcher | `templates.js`, `main.js`, `style.css`, `admin.js`, `admin.html`, `data/site-data.json` | AED base; geo-detect via `/api/geo`; localStorage preference |
| Consent banner (P2-07) | `worker/index.js`, `wrangler.jsonc`, `templates.js`, `main.js`, `style.css`, `data/site-data.json` (privacy policy) | EU, EEA, UK, CH only; Consent Mode v2; Pixel waits for consent |
| Order form (P2-09) | `worker/orders.js`, `worker/access.js`, `worker/index.js`, `worker/schema.sql`, `wrangler.jsonc`, `templates.js`, `assets/js/order.js`, `main.js`, `style.css`, `admin/orders/index.html`, `assets/admin/orders.js`, `_headers`, `data/site-data.json` (order settings, privacy, terms, shipping) | D1 `sok-orders`; Turnstile; order ID SOK-YYMMDD-XXXX; team list behind Access; no email alerts |
| Cart and checkout (17 Dec 2026) | `assets/js/cart.js` (new), `assets/js/order.js` (`?v=3`), `templates.js` (`buyActions`, header cart, `cartCatalog`, checkout page, `forStore` keeps `__aed`/`__inr`), `style.css`, `worker/orders.js` (`items`, `orderLines`, `orderTotal`), `worker/customers.js` (lines in `present()`, totals, analytics per line), `worker/mail.js`, `worker/schema.sql`, `worker/migrations/006_cart_items.sql`, `assets/admin/orders.js` and `.css` (`?v=6`), `data/site-data.json` (FAQ, How it works, privacy policy: `sok_cart` and `sok_store`) | Migration 006; old single-product requests still accepted |
| Email order alerts (17 Dec 2026) | `worker/mail.js`, `worker/orders.js`, `worker/index.js` (`ctx`), `worker/console.js` (`alerts` on `/me`, `/api/admin/alerts/test`), `worker/schema.sql`, `worker/migrations/005_order_alerts.sql`, `wrangler.jsonc` (`ZEPTOMAIL_HOST`), `admin/orders/index.html`, `assets/admin/orders.js`, `assets/admin/orders.css`, `data/site-data.json` (privacy policy) | Zoho ZeptoMail; off until `ZEPTOMAIL_TOKEN` is set; migration 005 |
| Address in parts, email required (16 Dec 2026) | `worker/orders.js`, `worker/customers.js`, `worker/schema.sql`, `worker/migrations/004_address_parts.sql`, `templates.js` (form fields, state and emirate lists, `order.js?v=2`), `assets/js/order.js`, `assets/admin/orders.js`, `admin/orders/index.html`, `data/site-data.json` (privacy policy, FAQ, How it works) | Migration 004; old single address box still accepted |
| Operations console, release 2 (16 Dec 2026) | `worker/customers.js`, `worker/console.js`, `worker/orders.js`, `worker/schema.sql`, `worker/migrations/003_customers.sql`, `wrangler.jsonc` (daily cron), `admin/orders/index.html`, `assets/admin/orders.js`, `assets/admin/orders.css`, `assets/js/main.js`, `assets/js/order.js`, `templates.js` (offers box), `data/site-data.json` (privacy policy, `order.marketingLabel`) | Customers tab and drawer; New order for WhatsApp, phone and Instagram; CSV import; offers-yes export; trust check with visit history and network; Owner-only Analytics; IP Owner-only, deleted after 90 days |
| Operations console, release 1 (16 Dec 2026) | `worker/console.js`, `worker/index.js`, `worker/orders.js`, `worker/schema.sql`, `worker/migrations/`, `admin/orders/index.html`, `assets/admin/orders.js`, `assets/admin/orders.css`, `_headers`, `tools/check_schema.py`, `.github/workflows/build-check.yml` | Stages new to delivered plus on hold, cancelled, returned; payment and shipping fields; timeline; Owner and Staff roles; migration 002 |
| Region stores (16 Dec 2026) | `templates.js` (`forStore`, `localiseIn`, `inrFor`, `storeScript`, header switch, hreflang, sitemap), `main.js` (store module, referrer kept across the redirect, INR off the switcher), `assets/js/order.js`, `worker/orders.js`, `style.css`, `data/site-data.json` (India prices), `tools/` (checks cover `in/`) | India store at /in/ in INR; international store unchanged at its addresses |
| IndexNow on every deploy (17 Dec 2026) | `.github/workflows/indexnow.yml`, `tools/indexnow.py`, `29a3c960e4594c82b83bb6ac0ba1cdc2.txt` (OpenSEO key), `CLAUDE.md` | Runs on a push to `main` and on a successful "Publish content" on `content`; sends sitemap pages only, after `wait-live` sees the new version (Cloudflare's Web Analytics beacon is ignored); key `154b4940bdda41ea9a8543ae95ac4f23.txt`; manual re-send from the Actions tab |
| India keywords and recipe pages (17 Dec 2026) | `templates.js` (`fillPrices`, `inText`, India fields in `head`, `renderIndex`, `renderProducts`, `renderProductDetail`; `renderRecipePage`, `recipeLd`, `recipeMethod`, recipe pages in `renderAll`, sitemap and `llms.txt`), `admin.js` (India fields, price questions, recipe page fields, preview, `validate`), `style.css`, `data/site-data.json`, `tools/check_jsonld.py`, `tools/parity_check.py`, `tools/check_output.py` | India titles, descriptions and H1s for kesar and price searches; price questions on `/in/products`; `/recipes/kashmiri-kahwa/`, `/recipes/kesar-doodh/`, `/recipes/zafrani-pulao/`; price tokens |
| Per-currency price markup | `templates.js`, `main.js`, `admin.js`, `data/site-data.json` | `markup` % per currency; admin-editable |

---

## Things you must NOT do on this project

- Do not add server-side code outside `worker/`, or Worker routes outside `/api/*`. Do not add any database other than the D1 order store above.
- Do not store user/customer data in this repo or in client-side code. Orders go to D1 (run guide P2-09); newsletter signups go to Mailchimp.
- Do not rebuild analytics that Google Analytics or Search Console already provide. The console's Analytics tab counts orders and the people who placed them, which neither of those can see; site-wide visits stay where they are.
- Do not send customer data to Google Analytics or the Meta Pixel, and do not use the order IP address for anything but checking an order, which is what the privacy policy says it is for.
- Do not add rating/review structured data (`aggregateRating`, review stars) unless real, displayed customer reviews exist — faking it breaks Google policy.
- Do not create indexable Markdown copies of pages for "AI SEO" — duplicate content hurts rankings.
- Do not make pop-ups that cover content on mobile page load (Google penalises intrusive interstitials).
- Do not refactor, rename, reformat, or "tidy" files you were not asked to change.
- Do not add new currencies to the switcher without adding them to `data/site-data.json` under `brand.currencies` first — the template generates options from the JSON, not from a hardcoded list.
