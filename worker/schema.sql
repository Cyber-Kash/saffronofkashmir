-- D1 database "sok-orders" (binding ORDERS). The current definition.
--
-- The live database is changed by the files in worker/migrations/, run in
-- order in the D1 console, never by running this file again. Change this
-- file and add a migration in the same pull request: tools/check_schema.py
-- fails when 001 plus every later migration does not build exactly this.
--
-- No IP address is stored, by design. No email address of staff is written
-- into the repo: staff rows are added on the console's Team page.

-- One row per order. The website form writes it (worker/orders.js); the
-- operations console moves it through its stages (worker/console.js).
CREATE TABLE IF NOT EXISTS orders (
  id             TEXT PRIMARY KEY,               -- SOK-YYMMDD-XXXX
  created_at     TEXT NOT NULL,                  -- ISO 8601, UTC
  updated_at     TEXT,
  status         TEXT NOT NULL DEFAULT 'new'
                 CHECK (status IN ('new','contacted','confirmed','packed','shipped',
                                   'delivered','on_hold','cancelled','returned')),
  product        TEXT NOT NULL,                  -- product id from site-data.json
  quantity       INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price     REAL NOT NULL,                  -- estimate, set by the Worker, not the browser
  currency       TEXT NOT NULL,                  -- AED, or INR for India
  name           TEXT NOT NULL,
  phone          TEXT NOT NULL,
  email          TEXT,
  country        TEXT NOT NULL,                  -- IN AE SA QA OM KW BH, or OTHER
  country_other  TEXT,                           -- the country typed in when country is OTHER
  city           TEXT NOT NULL,
  address        TEXT NOT NULL,
  postal_code    TEXT,
  contact_pref   TEXT NOT NULL CHECK (contact_pref IN ('whatsapp','email')),
  notes          TEXT,
  consent_at     TEXT NOT NULL,
  ref_first      TEXT,
  ref_last       TEXT,
  stage_at       TEXT,                           -- when the order entered its current stage
  hold_from      TEXT CHECK (hold_from IS NULL OR hold_from IN ('new','contacted','confirmed','packed')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','refunded')),
  payment_method TEXT CHECK (payment_method IS NULL OR
                             payment_method IN ('bank','upi','card','cash','cod','other')),
  courier        TEXT,
  tracking       TEXT,
  source         TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web','whatsapp','phone','instagram','test')),
  version        INTEGER NOT NULL DEFAULT 0,     -- +1 on every change; stops two people overwriting each other
  -- Added by migration 003, in this order, so they sit last.
  customer_id    INTEGER,                        -- customers.id; filled at order time, or by the console's catch-up
  ip             TEXT,                           -- CF-Connecting-IP of the order form; blanked after 90 days
  net_country    TEXT,                           -- what Cloudflare reads from that IP
  net_region     TEXT,
  net_city       TEXT,
  net_tz         TEXT,
  net_asn        INTEGER,
  net_org        TEXT,                           -- the network provider's name
  journey        TEXT,                           -- JSON visit history sent by the browser with the form
  marketing_optin INTEGER,                       -- 1 when the offers box was ticked
  import_key     TEXT,                           -- imported orders only; a re-import of the same row is skipped
  -- Added by migration 004: the delivery address in parts, from the order
  -- form. `address` above still holds them joined, one per line.
  building       TEXT,                           -- flat, villa or house number and building
  street         TEXT,
  area           TEXT,                           -- area or locality
  address2       TEXT,                           -- optional second line: floor, landmark
  region         TEXT,                           -- state in India, emirate in the UAE
  -- Added by migration 005: the team's email alert for a website order.
  alert_at       TEXT,                           -- when it was sent or tried
  alert_status   TEXT,                           -- sent:<people> or failed:<reason>; empty = alerts were off
  -- Added by migration 006: the cart. product, quantity and unit_price above
  -- hold the first line; these hold all of them. Empty on older orders.
  items          TEXT,                           -- JSON [{product, quantity, unit_price}], priced by the Worker
  total          REAL                            -- sum of the lines, in the order's currency
);
CREATE INDEX IF NOT EXISTS orders_created_at ON orders (created_at);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status);
CREATE INDEX IF NOT EXISTS orders_customer ON orders (customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS orders_import_key ON orders (import_key);

-- The timeline. One row per change or note, written in the same database
-- step as the change. The console has no way to edit or delete a row; the
-- monthly purge removes them with their order.
CREATE TABLE IF NOT EXISTS order_events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id       TEXT NOT NULL,
  at             TEXT NOT NULL,                  -- ISO 8601, UTC
  actor          TEXT NOT NULL,                  -- the staff email from the Access token
  kind           TEXT NOT NULL CHECK (kind IN ('stage','payment','shipping','note')),
  detail         TEXT NOT NULL                   -- JSON: {from, to, reason} or {text}
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events (order_id, id);

-- Who may use the console. Cloudflare Access decides who can reach it; this
-- table decides what they can do. No row, or active = 0, means refused.
CREATE TABLE IF NOT EXISTS staff (
  email          TEXT PRIMARY KEY,               -- lower case
  name           TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('owner','staff')),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  added_at       TEXT NOT NULL,
  added_by       TEXT,
  last_seen      TEXT
);

-- One customer per phone number (digits with the country code). Orders from
-- the website, from staff and from the WhatsApp import all land here. Deleted
-- by the daily clean-up once no orders remain and there has been no contact
-- for the retention period.
CREATE TABLE IF NOT EXISTS customers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  phone          TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  email          TEXT,
  country        TEXT,
  city           TEXT,
  address        TEXT,
  postal_code    TEXT,
  first_contact_at TEXT NOT NULL,
  first_channel  TEXT NOT NULL CHECK (first_channel IN ('web','whatsapp','phone','instagram','other')),
  last_contact_at TEXT NOT NULL,
  marketing      TEXT NOT NULL DEFAULT 'unknown' CHECK (marketing IN ('yes','no','unknown')),
  marketing_at   TEXT,
  marketing_source TEXT,
  staff_edited   INTEGER NOT NULL DEFAULT 0,     -- 1 once staff set name or email: forms never overwrite them
  created_at     TEXT NOT NULL,
  updated_at     TEXT,
  version        INTEGER NOT NULL DEFAULT 0,
  region         TEXT                            -- added by migration 004: state or emirate
);
CREATE INDEX IF NOT EXISTS customers_last_contact ON customers (last_contact_at);

-- The customer's timeline: notes, imports, edits and marketing changes.
-- customer_id 0 holds console-wide entries such as exports.
CREATE TABLE IF NOT EXISTS customer_events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id    INTEGER NOT NULL,
  at             TEXT NOT NULL,
  actor          TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('note','import','edit','marketing','export')),
  detail         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS customer_events_customer ON customer_events (customer_id, id);
