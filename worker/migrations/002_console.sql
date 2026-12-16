-- Migration 002: operations console, release 1.
--
-- Run once in the D1 console (Cloudflare dashboard, D1, sok-orders,
-- Console), before the console code is merged. Export the orders table
-- first. The old Worker keeps working on the new table: every column it
-- writes still exists and every status it sets is still allowed.
--
-- SQLite cannot change a CHECK constraint in place, so orders is copied into
-- a new table with the wider stage list and renamed. The column definitions
-- below must match worker/schema.sql exactly; tools/check_schema.py fails if
-- they drift.

CREATE TABLE orders_v2 (
  id             TEXT PRIMARY KEY,
  created_at     TEXT NOT NULL,
  updated_at     TEXT,
  status         TEXT NOT NULL DEFAULT 'new'
                 CHECK (status IN ('new','contacted','confirmed','packed','shipped',
                                   'delivered','on_hold','cancelled','returned')),
  product        TEXT NOT NULL,
  quantity       INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price     REAL NOT NULL,
  currency       TEXT NOT NULL,
  name           TEXT NOT NULL,
  phone          TEXT NOT NULL,
  email          TEXT,
  country        TEXT NOT NULL,
  country_other  TEXT,
  city           TEXT NOT NULL,
  address        TEXT NOT NULL,
  postal_code    TEXT,
  contact_pref   TEXT NOT NULL CHECK (contact_pref IN ('whatsapp','email')),
  notes          TEXT,
  consent_at     TEXT NOT NULL,
  ref_first      TEXT,
  ref_last       TEXT,
  stage_at       TEXT,
  hold_from      TEXT CHECK (hold_from IS NULL OR hold_from IN ('new','contacted','confirmed','packed')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','refunded')),
  payment_method TEXT CHECK (payment_method IS NULL OR
                             payment_method IN ('bank','upi','card','cash','cod','other')),
  courier        TEXT,
  tracking       TEXT,
  source         TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web','whatsapp','phone','instagram','test')),
  version        INTEGER NOT NULL DEFAULT 0
);

INSERT INTO orders_v2 (id, created_at, updated_at, status, product, quantity, unit_price, currency,
  name, phone, email, country, country_other, city, address, postal_code, contact_pref, notes,
  consent_at, ref_first, ref_last, stage_at)
SELECT id, created_at, updated_at, status, product, quantity, unit_price, currency,
  name, phone, email, country, country_other, city, address, postal_code, contact_pref, notes,
  consent_at, ref_first, ref_last, COALESCE(updated_at, created_at)
FROM orders;

DROP TABLE orders;
ALTER TABLE orders_v2 RENAME TO orders;
CREATE INDEX IF NOT EXISTS orders_created_at ON orders (created_at);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status);

CREATE TABLE IF NOT EXISTS order_events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id       TEXT NOT NULL,
  at             TEXT NOT NULL,
  actor          TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('stage','payment','shipping','note')),
  detail         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events (order_id, id);

CREATE TABLE IF NOT EXISTS staff (
  email          TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('owner','staff')),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  added_at       TEXT NOT NULL,
  added_by       TEXT,
  last_seen      TEXT
);

-- Then, separately and NOT from this file (no email address goes in the
-- repo), add the first owner in the D1 console:
--   INSERT INTO staff (email, name, role, active, added_at, added_by)
--   VALUES ('<owner address>', '<name>', 'owner', 1, '<ISO time>', 'migration 002');
