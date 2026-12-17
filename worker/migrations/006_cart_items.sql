-- Migration 006: an order can hold more than one product (the cart).
--
-- Run once in the D1 console before the code that writes these columns is
-- merged. Take a Time Travel bookmark first (/bookmark). Added columns only,
-- so the code before it keeps working: it never names them.
--
-- items: the order's lines as JSON, [{"product","quantity","unit_price"}],
--        priced by the Worker, never by the browser.
-- total: the sum of the lines, in the order's currency.
-- product, quantity and unit_price still hold the first line, so anything
-- that reads only them sees a real line. Orders from before the cart, and
-- the team's own orders and imports, leave both empty and are read as the
-- single line those three columns describe.

ALTER TABLE orders ADD COLUMN items TEXT;
ALTER TABLE orders ADD COLUMN total REAL;
