-- Migration 005: the result of the team's email alert for each website order.
--
-- Run once in the D1 console before the code that writes these columns is
-- merged. Take a Time Travel bookmark first (/bookmark). Added columns only,
-- so the code before it keeps working: it never names them. Orders placed
-- before alerts existed keep both empty.

ALTER TABLE orders ADD COLUMN alert_at TEXT;
ALTER TABLE orders ADD COLUMN alert_status TEXT;
