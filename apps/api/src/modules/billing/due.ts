import { Prisma } from "@kebo/database";
import type { MoneyCtx } from "./position";
import type { PrismaService, Tx } from "../../database/prisma.service";

type Db = PrismaService["db"] | Tx;

/*
 * The money rules of position.ts (orderPosition, supplierPosition) said in SQL,
 * so the screens that list what is owed read only those orders, not every
 * order there ever was. The figures agree with the TypeScript to the cent
 * (test/single-truth.test.ts checks it): exact numeric arithmetic and round()
 * (half away from zero) at the same steps as multiplyMinor / divideMinor.
 */

/** Units of the order's currency per one unit of the main currency, as orderRate: 1, the order's own rate, else Settings'. */
const orderPerMainSql = (fx: MoneyCtx) =>
  Prisma.sql`(case when o.currency = ${fx.main} then 1::numeric
                   when o.main_currency = ${fx.main} and o.main_rate > 0 then o.main_rate
                   else nullif((${JSON.stringify(fx.rates)}::jsonb ->> o.currency::text)::numeric, 0) end)`;

/**
 * An expense in the currency `to` (minor units): its own amount when it is in
 * that currency, else at its own rate into the main currency and at `perMain`
 * on (null without a rate), as expenseIn.
 */
const expenseInSql = (to: Prisma.Sql, perMain: Prisma.Sql) =>
  Prisma.sql`(case when e.currency = ${to} then round(e.amount * 100) else round(round(e.amount * 100 / e.rate) * ${perMain}) end)`;

/** Expenses charged to the customer on order `o`, in its currency (minor units); none without the expenses module. */
const chargedSql = (fx: MoneyCtx) =>
  !fx.expensesOn
    ? Prisma.sql`0`
    : Prisma.sql`coalesce((select sum(${expenseInSql(Prisma.sql`o.currency`, orderPerMainSql(fx))})
                       from expenses e where e.order_id = o.id and e.voided_at is null and e.borne_by = 'customer'), 0)`;

/** What came in on order `o` in its currency, with the bank charges (minor units). */
const settledSql = Prisma.sql`coalesce((select sum((p.amount + p.bank_charges) * 100) from allocations p
                                         where p.order_id = o.id and p.target = 'order' and p.voided_at is null), 0)`;

export interface PositionRow {
  id: string;
  totalMinor: number;
  chargedMinor: number;
  settledMinor: number;
  /** total + charged − settled, never below 0. */
  dueMinor: number;
}

/** Each order's total, charged, settled and due, worked out in the database (cancelled orders left out). */
export async function positionsSql(db: Db, fx: MoneyCtx, ids?: string[]): Promise<PositionRow[]> {
  return db.$queryRaw<PositionRow[]>`
    select id, "totalMinor", "chargedMinor", "settledMinor", greatest("totalMinor" + "chargedMinor" - "settledMinor", 0) as "dueMinor"
    from (
      select o.id, (o.total * 100)::float8 as "totalMinor", ${chargedSql(fx)}::float8 as "chargedMinor", ${settledSql}::float8 as "settledMinor"
      from orders o
      where o.status <> 'cancelled' ${ids ? Prisma.sql`and o.id = any(${ids}::uuid[])` : Prisma.empty}
    ) x`;
}

/**
 * Orders with money still to come in from the customer: the order total and
 * what was charged to them, less what was received in its currency (amount
 * plus bank charges).
 */
export async function ordersWithMoneyDue(prisma: PrismaService, fx: MoneyCtx): Promise<string[]> {
  return (await positionsSql(prisma.db, fx)).filter((r) => r.dueMinor > 0).map((r) => r.id);
}

/**
 * What one order line owes its supplier, in minor units of the supplier's
 * currency: its frozen price with tax on top (or as it is, when the price had
 * the tax included), rounded to the cent, times the quantity, rounded again.
 * Exact numeric arithmetic and round() (half away from zero), the same as
 * supplierUnitCostMinor and multiplyMinor in @kebo/money, so the database and
 * the app agree to the cent.
 */
export const owedLineSql = (price: Prisma.Sql, tax: Prisma.Sql, included: Prisma.Sql, quantity: Prisma.Sql) =>
  Prisma.sql`round(round(${price} * (case when ${included} then 100 else 100 + greatest(coalesce(${tax}, 0), 0) end)) * ${quantity})`;

export interface SupplierPositionRow {
  orderId: string;
  supplierId: string;
  currency: string;
  owedMinor: number;
  paidMinor: number;
  takenOffMinor: number;
  toPayMinor: number;
}

/**
 * What we owe each supplier on each order (not cancelled), as supplierPosition:
 * its lines' prices with tax, less what we paid it in that currency and the
 * expenses it bears (in the expense's currency when it owes in it, else its
 * first currency A→Z, turned at the expense's rate and the Settings rate).
 */
export async function supplierPositionsSql(db: Db, fx: MoneyCtx, orderIds?: string[]): Promise<SupplierPositionRow[]> {
  const perMain = Prisma.sql`(case when t.currency = ${fx.main} then 1::numeric else nullif((${JSON.stringify(fx.rates)}::jsonb ->> t.currency::text)::numeric, 0) end)`;
  return db.$queryRaw<SupplierPositionRow[]>`
    with owed as (
      select ol.order_id, ol.supplier_id, ol.supplier_currency as currency,
             sum(${owedLineSql(Prisma.sql`ol.supplier_unit_price`, Prisma.sql`ol.supplier_tax_rate`, Prisma.sql`ol.supplier_tax_included`, Prisma.sql`ol.quantity`)}) as owed
      from order_lines ol
      join orders o on o.id = ol.order_id and o.status <> 'cancelled'
      where ol.supplier_id is not null and ol.supplier_unit_price is not null and ol.supplier_currency is not null
        ${orderIds ? Prisma.sql`and ol.order_id = any(${orderIds}::uuid[])` : Prisma.empty}
      group by 1, 2, 3
    ),
    paid as (
      select a.purchase_order_id as order_id, m.party_id as supplier_id, m.currency, sum(a.share * 100) as paid
      from allocations a join money_movements m on m.id = a.movement_id
      where a.target = 'purchase' and a.voided_at is null
      group by 1, 2, 3
    ),
    target as (
      select e.order_id, e.supplier_id, e.currency as from_currency, e.amount, e.rate,
             coalesce(
               (select w.currency from owed w where w.order_id = e.order_id and w.supplier_id = e.supplier_id and w.currency = e.currency),
               (select min(w.currency) from owed w where w.order_id = e.order_id and w.supplier_id = e.supplier_id)
             ) as currency
      from expenses e
      where e.voided_at is null and e.borne_by in ('supplier', 'factory') and e.supplier_id is not null and e.order_id is not null and ${fx.expensesOn}
    ),
    taken as (
      select t.order_id, t.supplier_id, t.currency,
             sum(case when t.from_currency = t.currency then round(t.amount * 100) else round(round(t.amount * 100 / t.rate) * ${perMain}) end) as taken
      from target t
      where t.currency is not null
      group by 1, 2, 3
    )
    select owed.order_id as "orderId", owed.supplier_id as "supplierId", owed.currency::text as currency,
           owed.owed::float8 as "owedMinor", coalesce(paid.paid, 0)::float8 as "paidMinor", coalesce(taken.taken, 0)::float8 as "takenOffMinor",
           greatest(owed.owed - coalesce(paid.paid, 0) - coalesce(taken.taken, 0), 0)::float8 as "toPayMinor"
    from owed
    left join paid on paid.order_id = owed.order_id and paid.supplier_id = owed.supplier_id and paid.currency = owed.currency
    left join taken on taken.order_id = owed.order_id and taken.supplier_id = owed.supplier_id and taken.currency = owed.currency`;
}

/**
 * Orders where we still owe a supplier: what the supplier lines cost (their
 * prices frozen on the order, with tax, in the supplier's currency) against
 * what we paid that supplier in that currency and the expenses it bears.
 */
export async function ordersOwingSuppliers(prisma: PrismaService, fx: MoneyCtx): Promise<string[]> {
  return [...new Set((await supplierPositionsSql(prisma.db, fx)).filter((r) => r.toPayMinor > 0).map((r) => r.orderId))];
}
