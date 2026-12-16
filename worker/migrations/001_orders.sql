-- Migration 001: the first orders table, run guide step P2-09 (December 2026).
-- Already applied to the live database in the D1 console. History only: do
-- not run it again. worker/schema.sql is the current definition, and
-- tools/check_schema.py proves that 001 followed by every later migration
-- builds exactly what schema.sql builds.
-- No IP address is stored, by design.
CREATE TABLE IF NOT EXISTS orders (
  id            TEXT PRIMARY KEY,                -- SOK-YYMMDD-XXXX
  created_at    TEXT NOT NULL,                   -- ISO 8601, UTC
  updated_at    TEXT,
  status        TEXT NOT NULL DEFAULT 'new'
                CHECK (status IN ('new','contacted','confirmed','shipped','cancelled')),
  product       TEXT NOT NULL,                   -- product id from site-data.json
  quantity      INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price    REAL NOT NULL,                   -- estimate, set by the Worker, not the browser
  currency      TEXT NOT NULL,                   -- AED, or INR for India
  name          TEXT NOT NULL,
  phone         TEXT NOT NULL,
  email         TEXT,
  country       TEXT NOT NULL,                   -- IN AE SA QA OM KW BH, or OTHER
  country_other TEXT,                            -- the country typed in when country is OTHER
  city          TEXT NOT NULL,
  address       TEXT NOT NULL,
  postal_code   TEXT,
  contact_pref  TEXT NOT NULL CHECK (contact_pref IN ('whatsapp','email')),
  notes         TEXT,
  consent_at    TEXT NOT NULL,
  ref_first     TEXT,
  ref_last      TEXT
);
CREATE INDEX IF NOT EXISTS orders_created_at ON orders (created_at);
