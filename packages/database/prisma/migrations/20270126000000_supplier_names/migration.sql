-- Rename R2a: the database says "supplier" (tables, columns, keys, indexes, the request status type).
--
-- The version before this one keeps working against it, for the moments of the deploy (it runs while this
-- migrates) and for the deploy's fallback (which starts it again if this version does not come up):
--   * a renamed table keeps a view under its old name, with the old column names (security_invoker: the
--     table's row-level security applies to whoever reads through it); the old version reads and writes there;
--   * a table that keeps its name keeps each renamed column as a shadow under its old name, kept the same as
--     the real one both ways by a trigger (a_old_names_<table>), and the company checks and the purchase order
--     also fire when the old version writes the shadow;
--   * the old type name "FactoryRequestStatus" is an enum of its own again, for the old version's casts, and the
--     view of the price requests shows the status in it (a trigger writes the table).
-- This version never uses any of them (the shadows are @ignore in the schema). Step R2b drops them all, once
-- no version that needs them runs. Stored values ("factory", "fx_factory", "factory_cannot_supply"…) are R3.

-- 0. Every table this changes, locked first and in one order: no deadlock with the version still serving it.
--    If one is busy for more than 10 s the migration stops and changes nothing; run the deploy again (after
--    `prisma migrate resolve --rolled-back 20270126000000_supplier_names`).
SET LOCAL lock_timeout = '10s';
LOCK TABLE "attachments", "expenses", "factory_order_facts", "factory_quote_lines", "factory_quotes", "factory_requests", "follow_ups", "ledger_entries", "notes", "order_cancellations", "order_factories", "order_lines", "orders", "quotation_options", "quote_lines" IN ACCESS EXCLUSIVE MODE;

-- 1. Tables, columns and the type.
ALTER TABLE "factory_quotes" RENAME TO "supplier_quotes";
ALTER TABLE "factory_quote_lines" RENAME TO "supplier_quote_lines";
ALTER TABLE "factory_requests" RENAME TO "supplier_requests";
ALTER TABLE "order_factories" RENAME TO "order_suppliers";
ALTER TABLE "factory_order_facts" RENAME TO "supplier_order_facts";
ALTER TABLE "attachments" RENAME COLUMN "factory_quote_id" TO "supplier_quote_id";
ALTER TABLE "expenses" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "supplier_order_facts" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "supplier_quote_lines" RENAME COLUMN "factory_quote_id" TO "supplier_quote_id";
ALTER TABLE "supplier_quotes" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "supplier_requests" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "supplier_requests" RENAME COLUMN "factory_quote_id" TO "supplier_quote_id";
ALTER TABLE "follow_ups" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "ledger_entries" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "notes" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "order_cancellations" RENAME COLUMN "factory_money" TO "supplier_money";
ALTER TABLE "order_suppliers" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "order_lines" RENAME COLUMN "factory_currency" TO "supplier_currency";
ALTER TABLE "order_lines" RENAME COLUMN "factory_id" TO "supplier_id";
ALTER TABLE "order_lines" RENAME COLUMN "factory_tax_included" TO "supplier_tax_included";
ALTER TABLE "order_lines" RENAME COLUMN "factory_tax_rate" TO "supplier_tax_rate";
ALTER TABLE "order_lines" RENAME COLUMN "factory_unit_price" TO "supplier_unit_price";
ALTER TABLE "orders" RENAME COLUMN "factory_order_no" TO "supplier_order_no";
ALTER TABLE "orders" RENAME COLUMN "factory_ordered_on" TO "supplier_ordered_on";
ALTER TABLE "quotation_options" RENAME COLUMN "factory_basis" TO "supplier_basis";
ALTER TABLE "quotation_options" RENAME COLUMN "factory_basis_place" TO "supplier_basis_place";
ALTER TABLE "quotation_options" RENAME COLUMN "factory_quote_id" TO "supplier_quote_id";
ALTER TABLE "quote_lines" RENAME COLUMN "factory_quote_line_id" TO "supplier_quote_line_id";
ALTER TABLE "quote_lines" RENAME COLUMN "factory_unit_price" TO "supplier_unit_price";
ALTER TYPE "FactoryRequestStatus" RENAME TO "SupplierRequestStatus";

-- 2. Keys and indexes, named as the schema names them.
ALTER TABLE "order_suppliers" RENAME CONSTRAINT "order_factories_pkey" TO "order_suppliers_pkey";
ALTER TABLE "supplier_order_facts" RENAME CONSTRAINT "factory_order_facts_pkey" TO "supplier_order_facts_pkey";
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_pkey" TO "supplier_quote_lines_pkey";
ALTER TABLE "supplier_quotes" RENAME CONSTRAINT "factory_quotes_pkey" TO "supplier_quotes_pkey";
ALTER TABLE "supplier_requests" RENAME CONSTRAINT "factory_requests_pkey" TO "supplier_requests_pkey";
ALTER TABLE "attachments" RENAME CONSTRAINT "attachments_factory_quote_id_fkey" TO "attachments_supplier_quote_id_fkey";
ALTER TABLE "expenses" RENAME CONSTRAINT "expenses_factory_id_fkey" TO "expenses_supplier_id_fkey";
ALTER TABLE "follow_ups" RENAME CONSTRAINT "follow_ups_factory_id_fkey" TO "follow_ups_supplier_id_fkey";
ALTER TABLE "ledger_entries" RENAME CONSTRAINT "ledger_entries_factory_id_fkey" TO "ledger_entries_supplier_id_fkey";
ALTER TABLE "notes" RENAME CONSTRAINT "notes_factory_id_fkey" TO "notes_supplier_id_fkey";
ALTER TABLE "order_lines" RENAME CONSTRAINT "order_lines_factory_id_fkey" TO "order_lines_supplier_id_fkey";
ALTER TABLE "order_suppliers" RENAME CONSTRAINT "order_factories_company_id_fkey" TO "order_suppliers_company_id_fkey";
ALTER TABLE "order_suppliers" RENAME CONSTRAINT "order_factories_factory_id_fkey" TO "order_suppliers_supplier_id_fkey";
ALTER TABLE "order_suppliers" RENAME CONSTRAINT "order_factories_fat_attended_by_fkey" TO "order_suppliers_fat_attended_by_fkey";
ALTER TABLE "order_suppliers" RENAME CONSTRAINT "order_factories_order_id_fkey" TO "order_suppliers_order_id_fkey";
ALTER TABLE "quotation_options" RENAME CONSTRAINT "quotation_options_factory_quote_id_fkey" TO "quotation_options_supplier_quote_id_fkey";
ALTER TABLE "quote_lines" RENAME CONSTRAINT "quote_lines_factory_quote_line_id_fkey" TO "quote_lines_supplier_quote_line_id_fkey";
ALTER TABLE "supplier_order_facts" RENAME CONSTRAINT "factory_order_facts_company_id_fkey" TO "supplier_order_facts_company_id_fkey";
ALTER TABLE "supplier_order_facts" RENAME CONSTRAINT "factory_order_facts_factory_id_fkey" TO "supplier_order_facts_supplier_id_fkey";
ALTER TABLE "supplier_order_facts" RENAME CONSTRAINT "factory_order_facts_order_id_fkey" TO "supplier_order_facts_order_id_fkey";
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_alternative_of_id_fkey" TO "supplier_quote_lines_alternative_of_id_fkey";
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_company_id_fkey" TO "supplier_quote_lines_company_id_fkey";
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_factory_quote_id_fkey" TO "supplier_quote_lines_supplier_quote_id_fkey";
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_parent_id_fkey" TO "supplier_quote_lines_parent_id_fkey";
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_requested_item_id_fkey" TO "supplier_quote_lines_requested_item_id_fkey";
ALTER TABLE "supplier_quotes" RENAME CONSTRAINT "factory_quotes_company_id_fkey" TO "supplier_quotes_company_id_fkey";
ALTER TABLE "supplier_quotes" RENAME CONSTRAINT "factory_quotes_created_by_fkey" TO "supplier_quotes_created_by_fkey";
ALTER TABLE "supplier_quotes" RENAME CONSTRAINT "factory_quotes_factory_id_fkey" TO "supplier_quotes_supplier_id_fkey";
ALTER TABLE "supplier_quotes" RENAME CONSTRAINT "factory_quotes_inquiry_id_fkey" TO "supplier_quotes_inquiry_id_fkey";
ALTER TABLE "supplier_requests" RENAME CONSTRAINT "factory_requests_company_id_fkey" TO "supplier_requests_company_id_fkey";
ALTER TABLE "supplier_requests" RENAME CONSTRAINT "factory_requests_created_by_fkey" TO "supplier_requests_created_by_fkey";
ALTER TABLE "supplier_requests" RENAME CONSTRAINT "factory_requests_factory_id_fkey" TO "supplier_requests_supplier_id_fkey";
ALTER TABLE "supplier_requests" RENAME CONSTRAINT "factory_requests_factory_quote_id_fkey" TO "supplier_requests_supplier_quote_id_fkey";
ALTER TABLE "supplier_requests" RENAME CONSTRAINT "factory_requests_inquiry_id_fkey" TO "supplier_requests_inquiry_id_fkey";
ALTER INDEX "attachments_factory_quote_id_idx" RENAME TO "attachments_supplier_quote_id_idx";
ALTER INDEX "expenses_factory_id_idx" RENAME TO "expenses_supplier_id_idx";
ALTER INDEX "follow_ups_factory_id_idx" RENAME TO "follow_ups_supplier_id_idx";
ALTER INDEX "ledger_entries_factory_id_idx" RENAME TO "ledger_entries_supplier_id_idx";
ALTER INDEX "notes_factory_id_at_idx" RENAME TO "notes_supplier_id_at_idx";
ALTER INDEX "order_lines_factory_id_idx" RENAME TO "order_lines_supplier_id_idx";
ALTER INDEX "order_factories_company_id_idx" RENAME TO "order_suppliers_company_id_idx";
ALTER INDEX "order_factories_factory_id_idx" RENAME TO "order_suppliers_supplier_id_idx";
ALTER INDEX "order_factories_fat_attended_by_idx" RENAME TO "order_suppliers_fat_attended_by_idx";
ALTER INDEX "order_factories_order_id_factory_id_key" RENAME TO "order_suppliers_order_id_supplier_id_key";
ALTER INDEX "quotation_options_factory_quote_id_idx" RENAME TO "quotation_options_supplier_quote_id_idx";
ALTER INDEX "quote_lines_factory_quote_line_id_idx" RENAME TO "quote_lines_supplier_quote_line_id_idx";
ALTER INDEX "factory_order_facts_company_id_ordered_on_idx" RENAME TO "supplier_order_facts_company_id_ordered_on_idx";
ALTER INDEX "factory_order_facts_factory_id_idx" RENAME TO "supplier_order_facts_supplier_id_idx";
ALTER INDEX "factory_quote_lines_alternative_of_id_idx" RENAME TO "supplier_quote_lines_alternative_of_id_idx";
ALTER INDEX "factory_quote_lines_company_id_idx" RENAME TO "supplier_quote_lines_company_id_idx";
ALTER INDEX "factory_quote_lines_factory_quote_id_idx" RENAME TO "supplier_quote_lines_supplier_quote_id_idx";
ALTER INDEX "factory_quote_lines_parent_id_idx" RENAME TO "supplier_quote_lines_parent_id_idx";
ALTER INDEX "factory_quote_lines_product_key_idx" RENAME TO "supplier_quote_lines_product_key_idx";
ALTER INDEX "factory_quote_lines_requested_item_id_idx" RENAME TO "supplier_quote_lines_requested_item_id_idx";
ALTER INDEX "factory_quotes_company_id_idx" RENAME TO "supplier_quotes_company_id_idx";
ALTER INDEX "factory_quotes_created_by_idx" RENAME TO "supplier_quotes_created_by_idx";
ALTER INDEX "factory_quotes_factory_id_idx" RENAME TO "supplier_quotes_supplier_id_idx";
ALTER INDEX "factory_quotes_inquiry_id_idx" RENAME TO "supplier_quotes_inquiry_id_idx";
ALTER INDEX "factory_requests_company_id_idx" RENAME TO "supplier_requests_company_id_idx";
ALTER INDEX "factory_requests_created_by_idx" RENAME TO "supplier_requests_created_by_idx";
ALTER INDEX "factory_requests_factory_id_idx" RENAME TO "supplier_requests_supplier_id_idx";
ALTER INDEX "factory_requests_factory_quote_id_idx" RENAME TO "supplier_requests_supplier_quote_id_idx";
ALTER INDEX "factory_requests_inquiry_id_factory_id_key" RENAME TO "supplier_requests_inquiry_id_supplier_id_key";

-- 3. Checks: their names (the values they allow are R3's).
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_parent_check" TO "supplier_quote_lines_parent_check";
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_qty" TO "supplier_quote_lines_qty";
ALTER TABLE "supplier_quote_lines" RENAME CONSTRAINT "factory_quote_lines_tax_rate_check" TO "supplier_quote_lines_tax_rate_check";
ALTER TABLE "supplier_quotes" RENAME CONSTRAINT "factory_quotes_advance_percent_check" TO "supplier_quotes_advance_percent_check";
ALTER TABLE "supplier_quotes" RENAME CONSTRAINT "factory_quotes_tax_rate_check" TO "supplier_quotes_tax_rate_check";
ALTER TABLE "supplier_quotes" RENAME CONSTRAINT "factory_quotes_terms_check" TO "supplier_quotes_terms_check";
ALTER TABLE "supplier_requests" RENAME CONSTRAINT "factory_requests_channel_check" TO "supplier_requests_channel_check";

-- 4. Functions that name the tables or columns.
CREATE OR REPLACE FUNCTION public.facts_mark_row(p_table text, r jsonb)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  c uuid := (r ->> 'company_id')::uuid;
BEGIN
  CASE p_table
    WHEN 'orders' THEN
      PERFORM facts_enqueue(c, 'order', (r ->> 'id')::uuid);
    WHEN 'order_lines', 'order_costs', 'allocations', 'invoices', 'order_deliveries', 'order_cancellations', 'order_payment_terms',
         'shipments', 'order_suppliers', 'order_claims', 'order_bank_steps', 'expenses' THEN
      IF coalesce(r ->> 'order_id', r ->> 'purchase_order_id') IS NOT NULL THEN
        PERFORM facts_enqueue(c, 'order', coalesce(r ->> 'order_id', r ->> 'purchase_order_id')::uuid);
      END IF;
    WHEN 'inquiries' THEN
      PERFORM facts_enqueue(c, 'inquiry', (r ->> 'id')::uuid);
    WHEN 'supplier_quotes', 'quotations' THEN
      PERFORM facts_enqueue(c, 'inquiry', (r ->> 'inquiry_id')::uuid);
    WHEN 'quotation_revisions' THEN
      PERFORM facts_enqueue(c, 'inquiry', (SELECT q."inquiry_id" FROM "quotations" q WHERE q."id" = (r ->> 'quotation_id')::uuid));
    WHEN 'quotation_options' THEN
      PERFORM facts_enqueue(c, 'inquiry', (SELECT q."inquiry_id" FROM "quotation_revisions" v JOIN "quotations" q ON q."id" = v."quotation_id"
                                             WHERE v."id" = (r ->> 'revision_id')::uuid));
    ELSE
      NULL;
  END CASE;
END $function$;
CREATE OR REPLACE FUNCTION public.purchase_order_for_line()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  yr text;
  n integer;
BEGIN
  IF NEW.supplier_id IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM "purchase_orders" WHERE order_id = NEW.order_id AND supplier_id = NEW.supplier_id) THEN RETURN NEW; END IF;
  SELECT extract(year FROM ordered_on)::int::text INTO yr FROM "orders" WHERE id = NEW.order_id;
  INSERT INTO "counters" (company_id, key, value) VALUES (NEW.company_id, 'PO-' || yr, 1)
    ON CONFLICT (company_id, key) DO UPDATE SET value = "counters".value + 1
    RETURNING value INTO n;
  INSERT INTO "purchase_orders" (company_id, order_id, supplier_id, number)
    VALUES (NEW.company_id, NEW.order_id, NEW.supplier_id, 'PO-' || yr || '-' || lpad(n::text, 4, '0'))
    ON CONFLICT (order_id, supplier_id) DO NOTHING;
  RETURN NEW;
END $function$;

-- 5. The company checks name their column: made again, as every other (20261110090200_same_company_links).
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT tgrelid::regclass::text AS t, tgname FROM pg_trigger
            WHERE NOT tgisinternal AND tgname LIKE 'same\_company\_%' AND (tgname ~ 'factor' OR pg_get_triggerdef(oid) ~ 'factor')
  LOOP
    EXECUTE format('DROP TRIGGER %I ON %I', r.tgname, r.t);
  END LOOP;
  FOR r IN
    SELECT cl.relname AS child, pa.relname AS parent, a.attname AS col, k.conname
      FROM pg_constraint k
      JOIN pg_class cl ON cl.oid = k.conrelid
      JOIN pg_class pa ON pa.oid = k.confrelid
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
      JOIN pg_attribute pk ON pk.attrelid = k.confrelid AND pk.attnum = k.confkey[1]
     WHERE k.contype = 'f' AND cl.relrowsecurity AND pa.relrowsecurity
       AND array_length(k.conkey, 1) = 1 AND pk.attname = 'id' AND a.attname <> 'company_id'
       AND cl.relnamespace = current_schema()::regnamespace
       AND NOT EXISTS (SELECT 1 FROM pg_trigger tg WHERE tg.tgrelid = k.conrelid AND tg.tgname = left('same_company_' || k.conname, 63))
     ORDER BY 1, 3
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF %I ON %I FOR EACH ROW EXECUTE FUNCTION enforce_same_company(%L, %L)',
                   left('same_company_' || r.conname, 63), r.col, r.child, r.parent, r.col);
  END LOOP;
END $$;

-- 6. The version before: a shadow column under each old name on the tables that keep their names.
ALTER TABLE "attachments" ADD COLUMN "factory_quote_id" uuid;
UPDATE "attachments" SET "factory_quote_id" = "supplier_quote_id";
CREATE FUNCTION a_old_names_attachments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_quote_id" IS NULL THEN NEW."supplier_quote_id" := NEW."factory_quote_id"; END IF;
    NEW."factory_quote_id" := NEW."supplier_quote_id";
  ELSE
    IF NEW."supplier_quote_id" IS DISTINCT FROM OLD."supplier_quote_id" THEN NEW."factory_quote_id" := NEW."supplier_quote_id";
  ELSIF NEW."factory_quote_id" IS DISTINCT FROM OLD."factory_quote_id" THEN NEW."supplier_quote_id" := NEW."factory_quote_id"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_attachments" BEFORE INSERT OR UPDATE ON "attachments" FOR EACH ROW EXECUTE FUNCTION a_old_names_attachments();
ALTER TABLE "expenses" ADD COLUMN "factory_id" uuid;
ALTER TABLE "expenses" DISABLE TRIGGER facts_mark;
UPDATE "expenses" SET "factory_id" = "supplier_id";
ALTER TABLE "expenses" ENABLE TRIGGER facts_mark;
CREATE FUNCTION a_old_names_expenses() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_id" IS NULL THEN NEW."supplier_id" := NEW."factory_id"; END IF;
    NEW."factory_id" := NEW."supplier_id";
  ELSE
    IF NEW."supplier_id" IS DISTINCT FROM OLD."supplier_id" THEN NEW."factory_id" := NEW."supplier_id";
  ELSIF NEW."factory_id" IS DISTINCT FROM OLD."factory_id" THEN NEW."supplier_id" := NEW."factory_id"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_expenses" BEFORE INSERT OR UPDATE ON "expenses" FOR EACH ROW EXECUTE FUNCTION a_old_names_expenses();
ALTER TABLE "follow_ups" ADD COLUMN "factory_id" uuid;
UPDATE "follow_ups" SET "factory_id" = "supplier_id";
CREATE FUNCTION a_old_names_follow_ups() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_id" IS NULL THEN NEW."supplier_id" := NEW."factory_id"; END IF;
    NEW."factory_id" := NEW."supplier_id";
  ELSE
    IF NEW."supplier_id" IS DISTINCT FROM OLD."supplier_id" THEN NEW."factory_id" := NEW."supplier_id";
  ELSIF NEW."factory_id" IS DISTINCT FROM OLD."factory_id" THEN NEW."supplier_id" := NEW."factory_id"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_follow_ups" BEFORE INSERT OR UPDATE ON "follow_ups" FOR EACH ROW EXECUTE FUNCTION a_old_names_follow_ups();
ALTER TABLE "ledger_entries" ADD COLUMN "factory_id" uuid;
UPDATE "ledger_entries" SET "factory_id" = "supplier_id";
CREATE FUNCTION a_old_names_ledger_entries() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_id" IS NULL THEN NEW."supplier_id" := NEW."factory_id"; END IF;
    NEW."factory_id" := NEW."supplier_id";
  ELSE
    IF NEW."supplier_id" IS DISTINCT FROM OLD."supplier_id" THEN NEW."factory_id" := NEW."supplier_id";
  ELSIF NEW."factory_id" IS DISTINCT FROM OLD."factory_id" THEN NEW."supplier_id" := NEW."factory_id"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_ledger_entries" BEFORE INSERT OR UPDATE ON "ledger_entries" FOR EACH ROW EXECUTE FUNCTION a_old_names_ledger_entries();
ALTER TABLE "notes" ADD COLUMN "factory_id" uuid;
UPDATE "notes" SET "factory_id" = "supplier_id";
CREATE FUNCTION a_old_names_notes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_id" IS NULL THEN NEW."supplier_id" := NEW."factory_id"; END IF;
    NEW."factory_id" := NEW."supplier_id";
  ELSE
    IF NEW."supplier_id" IS DISTINCT FROM OLD."supplier_id" THEN NEW."factory_id" := NEW."supplier_id";
  ELSIF NEW."factory_id" IS DISTINCT FROM OLD."factory_id" THEN NEW."supplier_id" := NEW."factory_id"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_notes" BEFORE INSERT OR UPDATE ON "notes" FOR EACH ROW EXECUTE FUNCTION a_old_names_notes();
ALTER TABLE "order_cancellations" ADD COLUMN "factory_money" character varying(12);
ALTER TABLE "order_cancellations" DISABLE TRIGGER facts_mark;
UPDATE "order_cancellations" SET "factory_money" = "supplier_money";
ALTER TABLE "order_cancellations" ENABLE TRIGGER facts_mark;
CREATE FUNCTION a_old_names_order_cancellations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_money" IS NULL THEN NEW."supplier_money" := NEW."factory_money"; END IF;
    NEW."factory_money" := NEW."supplier_money";
  ELSE
    IF NEW."supplier_money" IS DISTINCT FROM OLD."supplier_money" THEN NEW."factory_money" := NEW."supplier_money";
  ELSIF NEW."factory_money" IS DISTINCT FROM OLD."factory_money" THEN NEW."supplier_money" := NEW."factory_money"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_order_cancellations" BEFORE INSERT OR UPDATE ON "order_cancellations" FOR EACH ROW EXECUTE FUNCTION a_old_names_order_cancellations();
ALTER TABLE "order_lines" ADD COLUMN "factory_currency" character(3);
ALTER TABLE "order_lines" ADD COLUMN "factory_id" uuid;
ALTER TABLE "order_lines" ADD COLUMN "factory_tax_included" boolean DEFAULT false NOT NULL;
ALTER TABLE "order_lines" ADD COLUMN "factory_tax_rate" numeric(5,2);
ALTER TABLE "order_lines" ADD COLUMN "factory_unit_price" numeric(14,2);
ALTER TABLE "order_lines" DISABLE TRIGGER facts_mark;
UPDATE "order_lines" SET "factory_currency" = "supplier_currency", "factory_id" = "supplier_id", "factory_tax_included" = "supplier_tax_included", "factory_tax_rate" = "supplier_tax_rate", "factory_unit_price" = "supplier_unit_price";
ALTER TABLE "order_lines" ENABLE TRIGGER facts_mark;
CREATE FUNCTION a_old_names_order_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_currency" IS NULL THEN NEW."supplier_currency" := NEW."factory_currency"; END IF;
    NEW."factory_currency" := NEW."supplier_currency";
    IF NEW."supplier_id" IS NULL THEN NEW."supplier_id" := NEW."factory_id"; END IF;
    NEW."factory_id" := NEW."supplier_id";
    IF NEW."supplier_tax_included" IS NOT DISTINCT FROM false AND NEW."factory_tax_included" IS DISTINCT FROM false THEN NEW."supplier_tax_included" := NEW."factory_tax_included"; END IF;
    NEW."factory_tax_included" := NEW."supplier_tax_included";
    IF NEW."supplier_tax_rate" IS NULL THEN NEW."supplier_tax_rate" := NEW."factory_tax_rate"; END IF;
    NEW."factory_tax_rate" := NEW."supplier_tax_rate";
    IF NEW."supplier_unit_price" IS NULL THEN NEW."supplier_unit_price" := NEW."factory_unit_price"; END IF;
    NEW."factory_unit_price" := NEW."supplier_unit_price";
  ELSE
    IF NEW."supplier_currency" IS DISTINCT FROM OLD."supplier_currency" THEN NEW."factory_currency" := NEW."supplier_currency";
  ELSIF NEW."factory_currency" IS DISTINCT FROM OLD."factory_currency" THEN NEW."supplier_currency" := NEW."factory_currency"; END IF;
    IF NEW."supplier_id" IS DISTINCT FROM OLD."supplier_id" THEN NEW."factory_id" := NEW."supplier_id";
  ELSIF NEW."factory_id" IS DISTINCT FROM OLD."factory_id" THEN NEW."supplier_id" := NEW."factory_id"; END IF;
    IF NEW."supplier_tax_included" IS DISTINCT FROM OLD."supplier_tax_included" THEN NEW."factory_tax_included" := NEW."supplier_tax_included";
  ELSIF NEW."factory_tax_included" IS DISTINCT FROM OLD."factory_tax_included" THEN NEW."supplier_tax_included" := NEW."factory_tax_included"; END IF;
    IF NEW."supplier_tax_rate" IS DISTINCT FROM OLD."supplier_tax_rate" THEN NEW."factory_tax_rate" := NEW."supplier_tax_rate";
  ELSIF NEW."factory_tax_rate" IS DISTINCT FROM OLD."factory_tax_rate" THEN NEW."supplier_tax_rate" := NEW."factory_tax_rate"; END IF;
    IF NEW."supplier_unit_price" IS DISTINCT FROM OLD."supplier_unit_price" THEN NEW."factory_unit_price" := NEW."supplier_unit_price";
  ELSIF NEW."factory_unit_price" IS DISTINCT FROM OLD."factory_unit_price" THEN NEW."supplier_unit_price" := NEW."factory_unit_price"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_order_lines" BEFORE INSERT OR UPDATE ON "order_lines" FOR EACH ROW EXECUTE FUNCTION a_old_names_order_lines();
ALTER TABLE "orders" ADD COLUMN "factory_order_no" character varying(60);
ALTER TABLE "orders" ADD COLUMN "factory_ordered_on" date;
ALTER TABLE "orders" DISABLE TRIGGER facts_mark;
UPDATE "orders" SET "factory_order_no" = "supplier_order_no", "factory_ordered_on" = "supplier_ordered_on";
ALTER TABLE "orders" ENABLE TRIGGER facts_mark;
CREATE FUNCTION a_old_names_orders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_order_no" IS NULL THEN NEW."supplier_order_no" := NEW."factory_order_no"; END IF;
    NEW."factory_order_no" := NEW."supplier_order_no";
    IF NEW."supplier_ordered_on" IS NULL THEN NEW."supplier_ordered_on" := NEW."factory_ordered_on"; END IF;
    NEW."factory_ordered_on" := NEW."supplier_ordered_on";
  ELSE
    IF NEW."supplier_order_no" IS DISTINCT FROM OLD."supplier_order_no" THEN NEW."factory_order_no" := NEW."supplier_order_no";
  ELSIF NEW."factory_order_no" IS DISTINCT FROM OLD."factory_order_no" THEN NEW."supplier_order_no" := NEW."factory_order_no"; END IF;
    IF NEW."supplier_ordered_on" IS DISTINCT FROM OLD."supplier_ordered_on" THEN NEW."factory_ordered_on" := NEW."supplier_ordered_on";
  ELSIF NEW."factory_ordered_on" IS DISTINCT FROM OLD."factory_ordered_on" THEN NEW."supplier_ordered_on" := NEW."factory_ordered_on"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_orders" BEFORE INSERT OR UPDATE ON "orders" FOR EACH ROW EXECUTE FUNCTION a_old_names_orders();
ALTER TABLE "quotation_options" ADD COLUMN "factory_basis" "Incoterm";
ALTER TABLE "quotation_options" ADD COLUMN "factory_basis_place" character varying(60);
ALTER TABLE "quotation_options" ADD COLUMN "factory_quote_id" uuid;
ALTER TABLE "quotation_options" DISABLE TRIGGER facts_mark;
UPDATE "quotation_options" SET "factory_basis" = "supplier_basis", "factory_basis_place" = "supplier_basis_place", "factory_quote_id" = "supplier_quote_id";
ALTER TABLE "quotation_options" ENABLE TRIGGER facts_mark;
CREATE FUNCTION a_old_names_quotation_options() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_basis" IS NULL THEN NEW."supplier_basis" := NEW."factory_basis"; END IF;
    NEW."factory_basis" := NEW."supplier_basis";
    IF NEW."supplier_basis_place" IS NULL THEN NEW."supplier_basis_place" := NEW."factory_basis_place"; END IF;
    NEW."factory_basis_place" := NEW."supplier_basis_place";
    IF NEW."supplier_quote_id" IS NULL THEN NEW."supplier_quote_id" := NEW."factory_quote_id"; END IF;
    NEW."factory_quote_id" := NEW."supplier_quote_id";
  ELSE
    IF NEW."supplier_basis" IS DISTINCT FROM OLD."supplier_basis" THEN NEW."factory_basis" := NEW."supplier_basis";
  ELSIF NEW."factory_basis" IS DISTINCT FROM OLD."factory_basis" THEN NEW."supplier_basis" := NEW."factory_basis"; END IF;
    IF NEW."supplier_basis_place" IS DISTINCT FROM OLD."supplier_basis_place" THEN NEW."factory_basis_place" := NEW."supplier_basis_place";
  ELSIF NEW."factory_basis_place" IS DISTINCT FROM OLD."factory_basis_place" THEN NEW."supplier_basis_place" := NEW."factory_basis_place"; END IF;
    IF NEW."supplier_quote_id" IS DISTINCT FROM OLD."supplier_quote_id" THEN NEW."factory_quote_id" := NEW."supplier_quote_id";
  ELSIF NEW."factory_quote_id" IS DISTINCT FROM OLD."factory_quote_id" THEN NEW."supplier_quote_id" := NEW."factory_quote_id"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_quotation_options" BEFORE INSERT OR UPDATE ON "quotation_options" FOR EACH ROW EXECUTE FUNCTION a_old_names_quotation_options();
ALTER TABLE "quote_lines" ADD COLUMN "factory_quote_line_id" uuid;
ALTER TABLE "quote_lines" ADD COLUMN "factory_unit_price" numeric(14,2);
UPDATE "quote_lines" SET "factory_quote_line_id" = "supplier_quote_line_id", "factory_unit_price" = "supplier_unit_price";
CREATE FUNCTION a_old_names_quote_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplier_quote_line_id" IS NULL THEN NEW."supplier_quote_line_id" := NEW."factory_quote_line_id"; END IF;
    NEW."factory_quote_line_id" := NEW."supplier_quote_line_id";
    IF NEW."supplier_unit_price" IS NULL THEN NEW."supplier_unit_price" := NEW."factory_unit_price"; END IF;
    NEW."factory_unit_price" := NEW."supplier_unit_price";
  ELSE
    IF NEW."supplier_quote_line_id" IS DISTINCT FROM OLD."supplier_quote_line_id" THEN NEW."factory_quote_line_id" := NEW."supplier_quote_line_id";
  ELSIF NEW."factory_quote_line_id" IS DISTINCT FROM OLD."factory_quote_line_id" THEN NEW."supplier_quote_line_id" := NEW."factory_quote_line_id"; END IF;
    IF NEW."supplier_unit_price" IS DISTINCT FROM OLD."supplier_unit_price" THEN NEW."factory_unit_price" := NEW."supplier_unit_price";
  ELSIF NEW."factory_unit_price" IS DISTINCT FROM OLD."factory_unit_price" THEN NEW."supplier_unit_price" := NEW."factory_unit_price"; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "a_old_names_quote_lines" BEFORE INSERT OR UPDATE ON "quote_lines" FOR EACH ROW EXECUTE FUNCTION a_old_names_quote_lines();

DO $$
DECLARE
  r record;
  def text;
  cols text;
BEGIN
  FOR r IN SELECT DISTINCT t.tgname, t.tgrelid
             FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
            WHERE NOT t.tgisinternal AND a.attname LIKE 'supplier\_%'
              AND EXISTS (SELECT 1 FROM pg_attribute s WHERE s.attrelid = t.tgrelid AND s.attname = 'factory_' || substr(a.attname, 10) AND NOT s.attisdropped)
  LOOP
    SELECT pg_get_triggerdef(t.oid) INTO def FROM pg_trigger t WHERE t.tgname = r.tgname AND t.tgrelid = r.tgrelid;
    -- Its columns, and the shadow of each that has one.
    SELECT string_agg(format('%I', c), ', ' ORDER BY n) INTO cols FROM (
      SELECT a.attname AS c, 1 AS n FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
       WHERE t.tgname = r.tgname AND t.tgrelid = r.tgrelid
      UNION ALL
      SELECT s.attname, 2 FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
        JOIN pg_attribute s ON s.attrelid = t.tgrelid AND s.attname = 'factory_' || substr(a.attname, 10) AND NOT s.attisdropped
       WHERE t.tgname = r.tgname AND t.tgrelid = r.tgrelid AND a.attname LIKE 'supplier\_%') x;
    EXECUTE format('DROP TRIGGER %I ON %s', r.tgname, r.tgrelid::regclass);
    EXECUTE regexp_replace(def, 'UPDATE OF .+? ON ', 'UPDATE OF ' || cols || ' ON ');
  END LOOP;
END $$;

-- 7. The version before: each renamed table under its old name, with its old column names.
-- Its casts name the old type, and Postgres compares a value only with one of the same enum type: the old name is
-- an enum of its own again, with the same values, and the view of the price requests shows the status in it.
CREATE TYPE "FactoryRequestStatus" AS ENUM ('sent', 'quoted', 'declined', 'no_reply');
GRANT USAGE ON TYPE "FactoryRequestStatus" TO kebo_app;
CREATE VIEW "factory_quotes" WITH (security_invoker = true) AS SELECT "id", "inquiry_id", "supplier_id" AS "factory_id", "reference", "received_on", "valid_until", "currency", "basis_place", "lead_time", "moq", "payment_terms", "notes", "created_by", "deleted_at", "created_at", "updated_at", "basis", "company_id", "tax_included", "tax_rate", "advance_percent", "warranty", "lead_days", "lead_from", "payment_parts", "warranty_months", "warranty_from" FROM "supplier_quotes";
ALTER VIEW "factory_quotes" ALTER COLUMN "currency" SET DEFAULT 'CNY'::bpchar;
ALTER VIEW "factory_quotes" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER VIEW "factory_quotes" ALTER COLUMN "company_id" SET DEFAULT app_company();
ALTER VIEW "factory_quotes" ALTER COLUMN "tax_included" SET DEFAULT false;
ALTER VIEW "factory_quotes" ALTER COLUMN "tax_rate" SET DEFAULT 0;
GRANT SELECT, INSERT, UPDATE, DELETE ON "factory_quotes" TO kebo_app;
CREATE VIEW "factory_quote_lines" WITH (security_invoker = true) AS SELECT "id", "supplier_quote_id" AS "factory_quote_id", "requested_item_id", "description", "model", "quantity", "unit", "unit_price", "sort_order", "tax_rate", "parent_id", "product_key", "company_id", "alternative_of_id" FROM "supplier_quote_lines";
ALTER VIEW "factory_quote_lines" ALTER COLUMN "unit" SET DEFAULT 'pcs'::character varying;
ALTER VIEW "factory_quote_lines" ALTER COLUMN "sort_order" SET DEFAULT 0;
ALTER VIEW "factory_quote_lines" ALTER COLUMN "tax_rate" SET DEFAULT 0;
ALTER VIEW "factory_quote_lines" ALTER COLUMN "company_id" SET DEFAULT app_company();
GRANT SELECT, INSERT, UPDATE, DELETE ON "factory_quote_lines" TO kebo_app;
CREATE VIEW "factory_requests" WITH (security_invoker = true) AS SELECT "id", "company_id", "inquiry_id", "supplier_id" AS "factory_id", "status"::text::"FactoryRequestStatus" AS "status", "sent_on", "reply_by", "supplier_quote_id" AS "factory_quote_id", "note", "created_by", "created_at", "updated_at", "channel" FROM "supplier_requests";
CREATE FUNCTION old_names_factory_requests() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r "supplier_requests";
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "supplier_requests" WHERE "id" = OLD."id";
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN OLD;
  ELSIF TG_OP = 'INSERT' THEN
    INSERT INTO "supplier_requests" ("id", "company_id", "inquiry_id", "supplier_id", "status", "sent_on", "reply_by", "supplier_quote_id", "note", "created_by", "created_at", "updated_at", "channel")
    VALUES (NEW."id", NEW."company_id", NEW."inquiry_id", NEW."factory_id", NEW."status"::text::"SupplierRequestStatus", NEW."sent_on", NEW."reply_by", NEW."factory_quote_id", NEW."note", NEW."created_by", NEW."created_at", NEW."updated_at", NEW."channel")
    RETURNING * INTO r;
  ELSE
    -- Only what the version before changed: a column it did not touch keeps what is there now (another may have
    -- written it since the version before read the row).
    UPDATE "supplier_requests" SET "company_id" = CASE WHEN NEW."company_id" IS DISTINCT FROM OLD."company_id" THEN NEW."company_id" ELSE "company_id" END, "inquiry_id" = CASE WHEN NEW."inquiry_id" IS DISTINCT FROM OLD."inquiry_id" THEN NEW."inquiry_id" ELSE "inquiry_id" END, "supplier_id" = CASE WHEN NEW."factory_id" IS DISTINCT FROM OLD."factory_id" THEN NEW."factory_id" ELSE "supplier_id" END, "status" = CASE WHEN NEW."status" IS DISTINCT FROM OLD."status" THEN NEW."status"::text::"SupplierRequestStatus" ELSE "status" END, "sent_on" = CASE WHEN NEW."sent_on" IS DISTINCT FROM OLD."sent_on" THEN NEW."sent_on" ELSE "sent_on" END, "reply_by" = CASE WHEN NEW."reply_by" IS DISTINCT FROM OLD."reply_by" THEN NEW."reply_by" ELSE "reply_by" END, "supplier_quote_id" = CASE WHEN NEW."factory_quote_id" IS DISTINCT FROM OLD."factory_quote_id" THEN NEW."factory_quote_id" ELSE "supplier_quote_id" END, "note" = CASE WHEN NEW."note" IS DISTINCT FROM OLD."note" THEN NEW."note" ELSE "note" END, "created_by" = CASE WHEN NEW."created_by" IS DISTINCT FROM OLD."created_by" THEN NEW."created_by" ELSE "created_by" END, "created_at" = CASE WHEN NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN NEW."created_at" ELSE "created_at" END, "updated_at" = CASE WHEN NEW."updated_at" IS DISTINCT FROM OLD."updated_at" THEN NEW."updated_at" ELSE "updated_at" END, "channel" = CASE WHEN NEW."channel" IS DISTINCT FROM OLD."channel" THEN NEW."channel" ELSE "channel" END
     WHERE "id" = OLD."id"
    RETURNING * INTO r;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  NEW."id" := r."id";
  NEW."company_id" := r."company_id";
  NEW."inquiry_id" := r."inquiry_id";
  NEW."factory_id" := r."supplier_id";
  NEW."status" := r."status"::text::"FactoryRequestStatus";
  NEW."sent_on" := r."sent_on";
  NEW."reply_by" := r."reply_by";
  NEW."factory_quote_id" := r."supplier_quote_id";
  NEW."note" := r."note";
  NEW."created_by" := r."created_by";
  NEW."created_at" := r."created_at";
  NEW."updated_at" := r."updated_at";
  NEW."channel" := r."channel";
  RETURN NEW;
END $$;
CREATE TRIGGER "old_names_factory_requests" INSTEAD OF INSERT OR UPDATE OR DELETE ON "factory_requests" FOR EACH ROW EXECUTE FUNCTION old_names_factory_requests();
ALTER VIEW "factory_requests" ALTER COLUMN "company_id" SET DEFAULT app_company();
ALTER VIEW "factory_requests" ALTER COLUMN "status" SET DEFAULT 'sent'::"FactoryRequestStatus";
ALTER VIEW "factory_requests" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;
GRANT SELECT, INSERT, UPDATE, DELETE ON "factory_requests" TO kebo_app;
CREATE VIEW "order_factories" WITH (security_invoker = true) AS SELECT "id", "company_id", "order_id", "supplier_id" AS "factory_id", "ready_on", "created_at", "updated_at", "ready_told_on", "ready_told_via", "ready_note", "fat_planned_on", "fat_attended_by", "fat_done_on", "fat_result", "fat_remarks", "goods_received_at" FROM "order_suppliers";
ALTER VIEW "order_factories" ALTER COLUMN "company_id" SET DEFAULT app_company();
ALTER VIEW "order_factories" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;
GRANT SELECT, INSERT, UPDATE, DELETE ON "order_factories" TO kebo_app;
CREATE VIEW "factory_order_facts" WITH (security_invoker = true) AS SELECT "order_id", "supplier_id" AS "factory_id", "company_id", "status", "ordered_on", "currency", "owed", "paid", "to_pay", "main_currency", "owed_main", "paid_main", "to_pay_main", "open_parts", "ready_promised", "ready_actual", "days_late", "on_time", "offers_sent", "offer_won", "claims", "computed_at" FROM "supplier_order_facts";
ALTER VIEW "factory_order_facts" ALTER COLUMN "company_id" SET DEFAULT app_company();
ALTER VIEW "factory_order_facts" ALTER COLUMN "open_parts" SET DEFAULT '[]'::jsonb;
ALTER VIEW "factory_order_facts" ALTER COLUMN "computed_at" SET DEFAULT CURRENT_TIMESTAMP;
GRANT SELECT, INSERT, UPDATE, DELETE ON "factory_order_facts" TO kebo_app;
