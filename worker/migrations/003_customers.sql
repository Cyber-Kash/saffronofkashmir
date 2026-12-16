-- Migration 003: customers, network data, visit history (console release 2).
--
-- Run once in the D1 console before the release 2 code is merged. Take a
-- Time Travel bookmark first (/bookmark). Added columns and new tables only,
-- so the code before it keeps working: it never names the new columns.
-- Orders that exist already are linked to customers by the console the
-- first time it loads, so there is no backfill step here.

ALTER TABLE orders ADD COLUMN customer_id INTEGER;
ALTER TABLE orders ADD COLUMN ip TEXT;
ALTER TABLE orders ADD COLUMN net_country TEXT;
ALTER TABLE orders ADD COLUMN net_region TEXT;
ALTER TABLE orders ADD COLUMN net_city TEXT;
ALTER TABLE orders ADD COLUMN net_tz TEXT;
ALTER TABLE orders ADD COLUMN net_asn INTEGER;
ALTER TABLE orders ADD COLUMN net_org TEXT;
ALTER TABLE orders ADD COLUMN journey TEXT;
ALTER TABLE orders ADD COLUMN marketing_optin INTEGER;
ALTER TABLE orders ADD COLUMN import_key TEXT;
CREATE INDEX IF NOT EXISTS orders_customer ON orders (customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS orders_import_key ON orders (import_key);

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
  staff_edited   INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT,
  version        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS customers_last_contact ON customers (last_contact_at);

CREATE TABLE IF NOT EXISTS customer_events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id    INTEGER NOT NULL,
  at             TEXT NOT NULL,
  actor          TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('note','import','edit','marketing','export')),
  detail         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS customer_events_customer ON customer_events (customer_id, id);
