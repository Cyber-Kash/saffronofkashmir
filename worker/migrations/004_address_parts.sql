-- Migration 004: the delivery address in parts, and the customer's state or
-- emirate.
--
-- Run once in the D1 console before the code that writes these columns is
-- merged. Take a Time Travel bookmark first (/bookmark). Added columns only,
-- so the code before it keeps working: it never names them. Existing orders
-- keep their one address box in `address` and leave these empty.

ALTER TABLE orders ADD COLUMN building TEXT;
ALTER TABLE orders ADD COLUMN street TEXT;
ALTER TABLE orders ADD COLUMN area TEXT;
ALTER TABLE orders ADD COLUMN address2 TEXT;
ALTER TABLE orders ADD COLUMN region TEXT;
ALTER TABLE customers ADD COLUMN region TEXT;
