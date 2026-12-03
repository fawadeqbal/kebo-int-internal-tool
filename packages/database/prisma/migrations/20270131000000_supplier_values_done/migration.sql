-- Rename R3c: the old stored values are gone. What R3a's containers wrote after R3b's conversion (the old values,
-- for the seconds before they stopped) is converted as R3b converted the rest; then the two enums lose their old
-- values and the checks that list values allow only today's, checked against every row. The version this deploys and
-- the one before it (R3b, which serves while this migrates and is the fallback) write only today's values and filter
-- by none of the old ones. History's saved JSON and money submissions' saved bodies stay as they were written (read
-- through a translation).
--
-- The tables whose columns or checks change are locked outright (a column's type and a check need it: their reads
-- wait until this commits, while the four tables with a lost reason or a claim status are rewritten and the ledger is
-- read through once); the others only against writes. Business tables first, then the ones most requests write last
-- (ledger, facts, history, the bell). An outright lock also waits for long reads (an export; Insights' rebuild and the
-- ledger's check, on the worker's first tick of the day). If any of the three LOCK statements waits more than 15 s, or
-- a request and the migration wait on each other and Postgres stops the migration (it may stop the request instead,
-- which then fails once), the migration stops and changes nothing; run the deploy again
-- (after `prisma migrate resolve --rolled-back 20270131000000_supplier_values_done`).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '15s';
LOCK TABLE "companies", "plans" IN EXCLUSIVE MODE;
LOCK TABLE "inquiries", "inquiry_stage_changes", "attachments", "expenses", "order_claims", "ledger_entries",
  "inquiry_facts" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "audit_logs", "notifications" IN EXCLUSIVE MODE;
SET LOCAL statement_timeout = DEFAULT;

ALTER TABLE "expenses" DISABLE TRIGGER "facts_mark";
ALTER TABLE "inquiries" DISABLE TRIGGER "facts_mark";
ALTER TABLE "order_claims" DISABLE TRIGGER "facts_mark";

-- 1. What was written the old way after R3b's conversion.
UPDATE "expenses"
   SET "borne_by" = CASE "borne_by" WHEN 'factory' THEN 'supplier' ELSE "borne_by" END,
       "step" = CASE "step" WHEN 'factory' THEN 'supplier' ELSE "step" END
 WHERE "borne_by" = 'factory' OR "step" = 'factory';
UPDATE "attachments" SET "step" = 'supplier' WHERE "step" = 'factory';
UPDATE "attachments" SET "kind" = 'supplier_quote' WHERE "kind" = 'factory_quote';
UPDATE "attachments" SET "section" = 'supplier_payments' WHERE "section" = 'factory_payments';
UPDATE "order_claims" SET "bearer" = 'supplier' WHERE "bearer" = 'factory';
UPDATE "order_claims" SET "status" = 'with_supplier' WHERE "status" = 'with_factory';
UPDATE "inquiries" SET "lost_reason" = 'supplier_cannot_supply' WHERE "lost_reason" = 'factory_cannot_supply';
UPDATE "inquiry_facts" SET "lost_reason" = 'supplier_cannot_supply' WHERE "lost_reason" = 'factory_cannot_supply';
UPDATE "inquiry_stage_changes" SET "lost_reason" = 'supplier_cannot_supply' WHERE "lost_reason" = 'factory_cannot_supply';
UPDATE "inquiry_stage_changes" SET "cause" = 'supplier_price_added' WHERE "cause" = 'factory_price_added';
UPDATE "audit_logs" SET "entity_type" = 'supplier' WHERE "entity_type" = 'factory';
UPDATE "audit_logs" SET "entity_type" = 'supplier_quote' WHERE "entity_type" = 'factory_quote';
UPDATE "audit_logs" SET "action" = 'flow.supplier_order' WHERE "action" = 'flow.factory_order';
UPDATE "notifications"
   SET "type" = CASE "type" WHEN 'reminder.factoryLate' THEN 'reminder.supplierLate' WHEN 'reminder.factoryDue' THEN 'reminder.supplierDue'
                WHEN 'mention.factory' THEN 'mention.supplier' ELSE "type" END,
       "message" = CASE WHEN "message" ->> 'kind' IN ('reminder.factoryLate', 'reminder.factoryDue', 'mention.factory')
                   THEN jsonb_set("message", '{kind}', to_jsonb(CASE "message" ->> 'kind' WHEN 'reminder.factoryLate' THEN 'reminder.supplierLate'
                        WHEN 'reminder.factoryDue' THEN 'reminder.supplierDue' ELSE 'mention.supplier' END))
                   ELSE "message" END
 WHERE "type" IN ('reminder.factoryLate', 'reminder.factoryDue', 'mention.factory')
    OR "message" ->> 'kind' IN ('reminder.factoryLate', 'reminder.factoryDue', 'mention.factory');
UPDATE "ledger_entries" SET "account" = 'supplier:' || substr("account", length('factory:') + 1) WHERE "account" LIKE 'factory:%';
UPDATE "ledger_entries" SET "source_type" = 'fx_supplier' WHERE "source_type" = 'fx_factory';
UPDATE "plans" SET "features" = array_replace("features", 'factory_requests', 'supplier_requests') WHERE 'factory_requests' = ANY ("features");
UPDATE "companies" SET "features_off" = array_replace("features_off", 'factory_requests', 'supplier_requests') WHERE 'factory_requests' = ANY ("features_off");

-- 2. The enums without their old values (a new type with today's values; the columns move over).
ALTER TABLE "order_claims" ALTER COLUMN "status" DROP DEFAULT;
ALTER TYPE "LostReason" RENAME TO "LostReason_old";
CREATE TYPE "LostReason" AS ENUM ('price_too_high', 'no_reply', 'supplier_cannot_supply', 'bought_elsewhere', 'customer_cancelled', 'duplicate_or_spam', 'other');
ALTER TABLE "inquiries" ALTER COLUMN "lost_reason" TYPE "LostReason" USING "lost_reason"::text::"LostReason";
ALTER TABLE "inquiry_stage_changes" ALTER COLUMN "lost_reason" TYPE "LostReason" USING "lost_reason"::text::"LostReason";
ALTER TABLE "inquiry_facts" ALTER COLUMN "lost_reason" TYPE "LostReason" USING "lost_reason"::text::"LostReason";
DROP TYPE "LostReason_old";
ALTER TYPE "ClaimStatus" RENAME TO "ClaimStatus_old";
CREATE TYPE "ClaimStatus" AS ENUM ('open', 'with_supplier', 'resolved', 'rejected');
ALTER TABLE "order_claims" ALTER COLUMN "status" TYPE "ClaimStatus" USING "status"::text::"ClaimStatus";
ALTER TABLE "order_claims" ALTER COLUMN "status" SET DEFAULT 'open';
DROP TYPE "ClaimStatus_old";

-- 3. The checks allow only today's values, checked against every row (one pass per table).
ALTER TABLE "attachments"
  DROP CONSTRAINT "attachments_kind_check",
  ADD CONSTRAINT "attachments_kind_check" CHECK ("kind" IN ('urs', 'drawing', 'photo', 'specification', 'supplier_quote', 'other')),
  DROP CONSTRAINT "attachments_step_check",
  ADD CONSTRAINT "attachments_step_check"
    CHECK ("step" IS NULL OR "step" IN ('payment', 'supplier', 'production', 'shipping', 'documents', 'delivery'));
ALTER TABLE "expenses"
  DROP CONSTRAINT "expenses_step_check",
  ADD CONSTRAINT "expenses_step_check"
    CHECK ("step" IS NULL OR "step" IN ('payment', 'supplier', 'production', 'shipping', 'documents', 'delivery')),
  DROP CONSTRAINT "expenses_borne_by_check",
  ADD CONSTRAINT "expenses_borne_by_check" CHECK ("borne_by" IN ('us', 'customer', 'supplier')),
  -- Borne by the supplier: which one.
  DROP CONSTRAINT "expenses_borne_by_factory_check",
  ADD CONSTRAINT "expenses_borne_by_supplier_check" CHECK ("borne_by" <> 'supplier' OR "supplier_id" IS NOT NULL);
ALTER TABLE "ledger_entries"
  DROP CONSTRAINT "ledger_entries_source_type_check",
  ADD CONSTRAINT "ledger_entries_source_type_check"
    CHECK ("source_type" IN ('order', 'purchase_order', 'movement', 'allocation', 'expense', 'account', 'fx_order', 'fx_supplier'));

ALTER TABLE "expenses" ENABLE TRIGGER "facts_mark";
ALTER TABLE "inquiries" ENABLE TRIGGER "facts_mark";
ALTER TABLE "order_claims" ENABLE TRIGGER "facts_mark";
