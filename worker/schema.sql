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
  version        INTEGER NOT NULL DEFAULT 0      -- +1 on every change; stops two people overwriting each other
);
CREATE INDEX IF NOT EXISTS orders_created_at ON orders (created_at);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status);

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
