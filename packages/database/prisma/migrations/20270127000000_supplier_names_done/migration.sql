-- Rename R2b: what R2a (20270126000000_supplier_names) kept for the version before it is dropped: the views under
-- the old table names, the shadow columns under the old column names and the triggers that kept them the same, and
-- the old type name. The version running when this migrates (R2a's) uses none of them, nor does its fallback.
-- Every table this changes, locked first and in one order (as R2a). If one is busy for more than 10 s the migration
-- stops and changes nothing; run the deploy again (after `prisma migrate resolve --rolled-back <this migration>`).
SET LOCAL lock_timeout = '10s';
LOCK TABLE "attachments", "expenses", "follow_ups", "ledger_entries", "notes", "order_cancellations", "order_lines", "order_suppliers", "orders", "quotation_options", "quote_lines", "supplier_order_facts", "supplier_quote_lines", "supplier_quotes", "supplier_requests" IN ACCESS EXCLUSIVE MODE;

-- 1. The views and the old type name.
DROP VIEW "factory_quotes";
DROP VIEW "factory_quote_lines";
DROP VIEW "factory_requests";
DROP VIEW "order_factories";
DROP VIEW "factory_order_facts";
DROP FUNCTION old_names_factory_requests();
DROP TYPE "FactoryRequestStatus";

-- 2. The triggers that also fired on a shadow fire on its column only again.
DO $$
DECLARE
  r record;
  def text;
  cols text;
BEGIN
  FOR r IN SELECT DISTINCT t.tgname, t.tgrelid
             FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
            WHERE NOT t.tgisinternal AND a.attname LIKE 'factory\_%'
              AND EXISTS (SELECT 1 FROM pg_attribute s WHERE s.attrelid = t.tgrelid AND s.attname = 'supplier_' || substr(a.attname, 9) AND NOT s.attisdropped)
  LOOP
    SELECT pg_get_triggerdef(t.oid) INTO def FROM pg_trigger t WHERE t.tgname = r.tgname AND t.tgrelid = r.tgrelid;
    SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum) INTO cols
      FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
     WHERE t.tgname = r.tgname AND t.tgrelid = r.tgrelid AND a.attname NOT LIKE 'factory\_%';
    EXECUTE format('DROP TRIGGER %I ON %s', r.tgname, r.tgrelid::regclass);
    EXECUTE regexp_replace(def, 'UPDATE OF .+? ON ', 'UPDATE OF ' || cols || ' ON ');
  END LOOP;
END $$;

-- 3. The shadow columns and the triggers that kept them the same.
DROP TRIGGER "a_old_names_attachments" ON "attachments";
DROP FUNCTION a_old_names_attachments();
ALTER TABLE "attachments" DROP COLUMN "factory_quote_id";
DROP TRIGGER "a_old_names_expenses" ON "expenses";
DROP FUNCTION a_old_names_expenses();
ALTER TABLE "expenses" DROP COLUMN "factory_id";
DROP TRIGGER "a_old_names_follow_ups" ON "follow_ups";
DROP FUNCTION a_old_names_follow_ups();
ALTER TABLE "follow_ups" DROP COLUMN "factory_id";
DROP TRIGGER "a_old_names_ledger_entries" ON "ledger_entries";
DROP FUNCTION a_old_names_ledger_entries();
ALTER TABLE "ledger_entries" DROP COLUMN "factory_id";
DROP TRIGGER "a_old_names_notes" ON "notes";
DROP FUNCTION a_old_names_notes();
ALTER TABLE "notes" DROP COLUMN "factory_id";
DROP TRIGGER "a_old_names_order_cancellations" ON "order_cancellations";
DROP FUNCTION a_old_names_order_cancellations();
ALTER TABLE "order_cancellations" DROP COLUMN "factory_money";
DROP TRIGGER "a_old_names_order_lines" ON "order_lines";
DROP FUNCTION a_old_names_order_lines();
ALTER TABLE "order_lines" DROP COLUMN "factory_currency";
ALTER TABLE "order_lines" DROP COLUMN "factory_id";
ALTER TABLE "order_lines" DROP COLUMN "factory_tax_included";
ALTER TABLE "order_lines" DROP COLUMN "factory_tax_rate";
ALTER TABLE "order_lines" DROP COLUMN "factory_unit_price";
DROP TRIGGER "a_old_names_orders" ON "orders";
DROP FUNCTION a_old_names_orders();
ALTER TABLE "orders" DROP COLUMN "factory_order_no";
ALTER TABLE "orders" DROP COLUMN "factory_ordered_on";
DROP TRIGGER "a_old_names_quotation_options" ON "quotation_options";
DROP FUNCTION a_old_names_quotation_options();
ALTER TABLE "quotation_options" DROP COLUMN "factory_basis";
ALTER TABLE "quotation_options" DROP COLUMN "factory_basis_place";
ALTER TABLE "quotation_options" DROP COLUMN "factory_quote_id";
DROP TRIGGER "a_old_names_quote_lines" ON "quote_lines";
DROP FUNCTION a_old_names_quote_lines();
ALTER TABLE "quote_lines" DROP COLUMN "factory_quote_line_id";
ALTER TABLE "quote_lines" DROP COLUMN "factory_unit_price";
