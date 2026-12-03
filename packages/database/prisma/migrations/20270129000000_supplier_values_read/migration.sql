-- Rename R3a: stored values that said "factory" will say "supplier". This step only makes room for the new ones:
-- the code reads both from now on and still writes the old ones (R3b switches the writing and converts what is
-- stored; R3c takes the old ones away). Nothing stored changes here.
--
-- The two enums get the new value beside the old (it can be used once this migration has committed).
ALTER TYPE "LostReason" ADD VALUE IF NOT EXISTS 'supplier_cannot_supply' AFTER 'factory_cannot_supply';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'with_supplier' AFTER 'with_factory';

-- The checks that list values allow the new one beside the old. NOT VALID: every row passed the check before, which
-- allows less, so the tables are not read again under the lock (the checks hold for every row written from now on;
-- R3c makes them again, valid). Every table this changes, locked first and in one order; if one is busy for more
-- than 10 s the migration stops and changes nothing (run the deploy again after
-- `prisma migrate resolve --rolled-back 20270129000000_supplier_values_read`).
SET LOCAL lock_timeout = '10s';
LOCK TABLE "attachments", "expenses", "ledger_entries" IN ACCESS EXCLUSIVE MODE;

ALTER TABLE "attachments" DROP CONSTRAINT "attachments_kind_check",
  ADD CONSTRAINT "attachments_kind_check" CHECK ("kind" IN ('urs', 'drawing', 'photo', 'specification', 'factory_quote', 'supplier_quote', 'other')) NOT VALID;
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_step_check",
  ADD CONSTRAINT "attachments_step_check" CHECK ("step" IS NULL OR "step" IN ('payment', 'factory', 'supplier', 'production', 'shipping', 'documents', 'delivery')) NOT VALID;
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_step_check",
  ADD CONSTRAINT "expenses_step_check" CHECK ("step" IS NULL OR "step" IN ('payment', 'factory', 'supplier', 'production', 'shipping', 'documents', 'delivery')) NOT VALID;
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_borne_by_check",
  ADD CONSTRAINT "expenses_borne_by_check" CHECK ("borne_by" IN ('us', 'customer', 'factory', 'supplier')) NOT VALID;
-- Borne by the supplier: which one. (Its name says supplier from R3c.)
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_borne_by_factory_check",
  ADD CONSTRAINT "expenses_borne_by_factory_check" CHECK ("borne_by" NOT IN ('factory', 'supplier') OR "supplier_id" IS NOT NULL) NOT VALID;
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_source_type_check",
  ADD CONSTRAINT "ledger_entries_source_type_check" CHECK ("source_type" IN ('order', 'purchase_order', 'movement', 'allocation', 'expense', 'account', 'fx_order', 'fx_factory', 'fx_supplier')) NOT VALID;
