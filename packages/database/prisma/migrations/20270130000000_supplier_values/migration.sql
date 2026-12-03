-- Rename R3b: what the database stores says supplier. The version this deploys (R3b) writes the new values; the
-- version before it (R3a), which serves while this migrates and which a failed deploy starts again, reads both.
-- What R3a's containers write after this commits (the old values, for the seconds before they stop) is converted by
-- R3c. History's saved JSON (an audit row's old and new values, the platform log) and a money submission's saved body
-- stay as they were written: they are read through a translation (the expense input takes both forms). A statement
-- counter keeps its key ("statement-factory-…"): its numbers were issued.
--
-- Every table this changes, locked first against writes (reads go on: R3a reads both forms), the business tables
-- before the ones most requests write last (ledger, facts, history, bell). If the locks are not all had within 15 s,
-- or a request and the migration wait on each other (Postgres then stops one, usually the migration), the migration
-- stops and changes nothing; run the deploy again
-- (after `prisma migrate resolve --rolled-back 20270130000000_supplier_values`).
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '15s';
LOCK TABLE "companies", "plans", "inquiries", "inquiry_stage_changes", "attachments", "expenses", "order_claims",
  "ledger_entries", "inquiry_facts", "audit_logs", "notifications" IN EXCLUSIVE MODE;
SET LOCAL statement_timeout = DEFAULT;

-- Insights' facts are the same before and after: they are not marked to be worked out again.
ALTER TABLE "expenses" DISABLE TRIGGER "facts_mark";
ALTER TABLE "inquiries" DISABLE TRIGGER "facts_mark";
ALTER TABLE "order_claims" DISABLE TRIGGER "facts_mark";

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

ALTER TABLE "expenses" ENABLE TRIGGER "facts_mark";
ALTER TABLE "inquiries" ENABLE TRIGGER "facts_mark";
ALTER TABLE "order_claims" ENABLE TRIGGER "facts_mark";
