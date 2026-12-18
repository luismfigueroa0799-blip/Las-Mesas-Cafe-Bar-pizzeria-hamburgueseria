-- Existing numbered orders are unchanged. NULL means a takeaway waiter comanda.
-- Run in the Las Mesas Neon database before authorizing the production release.
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE public.camarero_comandas ALTER COLUMN mesa DROP NOT NULL;
COMMIT;
