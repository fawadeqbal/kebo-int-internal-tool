import { Injectable } from "@nestjs/common";
import { decimalToMinor, fromDbDate, fromDbDateOrNull, type Prisma, isSupplier } from "@kebo/database";
import { ledgerAccount, paperNumber, type LedgerSource, type PaymentKind } from "@kebo/shared";
import { todayIn } from "@kebo/utils";
import { type Tx } from "../../database/prisma.service";
import { Clock } from "../../common/time/clock.service";
import { orderRate } from "../money/order-money";
import {
  allocationPlan,
  expensePlan,
  supplierPaymentPlan,
  fxPlan,
  openingPlan,
  orderPlan,
  movementPlan,
  purchasePlan,
  transferPlan,
  type DocPlan,
  type OrderDoc,
  type RuleCtx,
} from "./rules";
import { type Touched } from "./posting-rows";

/** What each document posts: the rows a sale, payment, cost or opening balance puts in the ledger, before they are compared and written. */
@Injectable()
export class PostingPlans {
  constructor(
    private readonly clock: Clock,
  ) {}

  private day(d: Date) {
    return todayIn(this.clock.timeZone, d);
  }

  private voidOf(at: Date | null, reason: string | null) {
    return at ? { on: this.day(at), reason } : null;
  }

  async plans(tx: Tx, refs: { type: LedgerSource; id: string }[], ctx: RuleCtx): Promise<DocPlan[]> {
    const ids = (t: LedgerSource) => refs.filter((r) => r.type === t).map((r) => r.id);
    const out: DocPlan[] = [];
    const rateOf = (o: { currency: string; mainCurrency: string | null; mainRate: Prisma.Decimal | null }) =>
      orderRate(o, ctx.main, ctx.rates);

    // Orders and their suppliers' parts.
    const poIds = ids("purchase_order");
    const orderIds = [...new Set([...ids("order"), ...poIds.map((s) => s.split(":")[0]!)])];
    if (orderIds.length) {
      const orders = await tx.order.findMany({
        where: { id: { in: orderIds } },
        select: {
          id: true,
          refNo: true,
          customerId: true,
          currency: true,
          total: true,
          orderedOn: true,
          status: true,
          cancellation: { select: { cancelledAt: true, reason: true } },
          mainCurrency: true,
          mainRate: true,
          lines: {
            where: { supplierId: { not: null } },
            select: {
              supplierId: true,
              supplierUnitPrice: true,
              supplierCurrency: true,
              supplierTaxRate: true,
              supplierTaxIncluded: true,
              quantity: true,
            },
          },
          papers: { where: { kind: "purchase-order" }, select: { ref: true, number: true, version: true }, orderBy: { version: "desc" } },
        },
      });
      const supplierIds = [...new Set(poIds.map((s) => s.split(":")[1]!))];
      const suppliers = new Map(
        (await tx.party.findMany({ where: { ...isSupplier, id: { in: supplierIds } }, select: { id: true, name: true } })).map((f) => [f.id, f]),
      );
      const byId = new Map(orders.map((o) => [o.id, o]));
      const docOf = (o: (typeof orders)[number]): OrderDoc => ({
        id: o.id,
        refNo: o.refNo,
        customerId: o.customerId,
        currency: o.currency,
        totalMinor: decimalToMinor(o.total),
        orderedOn: fromDbDate(o.orderedOn),
        rate: rateOf(o),
        cancelled:
          o.status === "cancelled"
            ? { on: o.cancellation ? this.day(o.cancellation.cancelledAt) : fromDbDate(o.orderedOn), reason: o.cancellation?.reason ?? null }
            : null,
      });
      for (const id of ids("order")) {
        const o = byId.get(id);
        if (o) out.push(orderPlan(docOf(o)));
      }
      for (const sid of poIds) {
        const [orderId, supplierId] = sid.split(":") as [string, string];
        const o = byId.get(orderId);
        const f = suppliers.get(supplierId);
        if (!o || !f) continue;
        const po = o.papers.find((p) => p.ref === supplierId);
        const ref = (po?.number ?? `${o.refNo} · ${f.name}`).slice(0, 60);
        const lines = o.lines.flatMap((l) =>
          l.supplierId && l.supplierUnitPrice !== null && l.supplierCurrency
            ? [
                {
                  supplierId: l.supplierId,
                  currency: l.supplierCurrency,
                  unitPriceMinor: decimalToMinor(l.supplierUnitPrice),
                  taxRate: l.supplierTaxRate?.toString() ?? 0,
                  taxIncluded: l.supplierTaxIncluded,
                  quantity: l.quantity.toString(),
                },
              ]
            : [],
        );
        out.push(purchasePlan(docOf(o), f, lines, ref, ctx));
      }
    }

    const orderSel = { select: { id: true, refNo: true, customerId: true, currency: true, mainCurrency: true, mainRate: true } } as const;
    const orderOf = (o: {
      id: string;
      refNo: string;
      customerId: string;
      currency: string;
      mainCurrency: string | null;
      mainRate: Prisma.Decimal | null;
    }) => ({
      id: o.id,
      refNo: o.refNo,
      customerId: o.customerId,
      currency: o.currency,
      rate: rateOf(o),
    });

    const numberOf = (a: { receiptNo: number | null; order: { refNo: string } | null }) =>
      a.order ? paperNumber(a.order.refNo, "payment-receipt", a.receiptNo) : "";

    if (ids("movement").length) {
      const rows = await tx.moneyMovement.findMany({
        where: { id: { in: ids("movement") } },
        include: {
          allocations: {
            where: { later: false },
            include: { order: orderSel, purchaseOrder: orderSel },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          },
          party: { select: { id: true, name: true } },
          account: { select: { id: true, currency: true } },
          toAccount: { select: { id: true, currency: true } },
        },
      });
      // FP-2026-0031-n: the n-th payment on that purchase order, in the order they were recorded (never renumbered).
      // Counted per purchase order: its allocations carry no order, so counting per order mixed the POs together.
      const purchaseIds = rows.flatMap((m) => (m.partyRole === "supplier" ? m.allocations.map((a) => a.id) : []));
      const ranks = purchaseIds.length
        ? await tx.$queryRaw<{ id: string; n: number }[]>`
            select id, n::int from (
              select id, row_number() over (partition by purchase_order_id order by created_at, id) as n
                from allocations where target = 'purchase'
                 and purchase_order_id in (select purchase_order_id from allocations where id = any(${purchaseIds}::uuid[]))) x
             where id = any(${purchaseIds}::uuid[])`
        : [];
      const rank = new Map(ranks.map((r) => [r.id, r.n]));
      for (const m of rows) {
        const voided = this.voidOf(m.voidedAt, m.voidReason);
        if (m.direction === "move") {
          out.push(
            transferPlan(
              {
                id: m.id,
                from: m.account!,
                to: m.toAccount!,
                outMinor: decimalToMinor(m.amount),
                inMinor: decimalToMinor(m.allocatable),
                on: fromDbDate(m.valueDate),
                note: m.note,
                voided,
              },
              ctx,
            ),
          );
          continue;
        }
        if (m.partyRole === "supplier") {
          const p = m.allocations[0];
          const po = p?.purchaseOrder;
          if (!p || !po) continue;
          out.push(
            supplierPaymentPlan(
              {
                id: m.id,
                ref: `FP-${po.refNo.replace(/^[A-Za-z]+-/, "")}-${rank.get(p.id) ?? 1}`,
                kind: p.kind as PaymentKind,
                order: orderOf(po),
                supplier: m.party!,
                amountMinor: decimalToMinor(m.amount),
                currency: m.currency,
                rate: Number(m.rate),
                accountId: m.accountId,
                paidOn: fromDbDate(m.valueDate),
                voided,
              },
              ctx,
            ),
          );
          continue;
        }
        const numbers = m.allocations.map(numberOf);
        const first = m.allocations[0]?.order;
        out.push(
          movementPlan(
            {
              id: m.id,
              ref: numbers.length ? `${numbers[0]}${numbers.length > 1 ? ` +${numbers.length - 1}` : ""}` : "",
              direction: m.direction as "in" | "out",
              partyId: m.partyId!,
              amountMinor: decimalToMinor(m.amount),
              currency: m.currency,
              allocCurrency: m.allocCurrency,
              rate: Number(m.rate),
              allocatableMinor: decimalToMinor(m.allocatable),
              accountId: m.accountId,
              valueDate: fromDbDate(m.valueDate),
              orderRate: first ? rateOf(first) : null,
              parts: m.allocations.flatMap((a) =>
                a.order
                  ? [
                      {
                        id: a.id,
                        ref: numberOf(a),
                        kind: a.kind as PaymentKind,
                        order: orderOf(a.order),
                        amountMinor: decimalToMinor(a.amount),
                        bankChargesMinor: decimalToMinor(a.bankCharges),
                        voided: !!a.voidedAt,
                      },
                    ]
                  : [],
              ),
              voided,
            },
            ctx,
          ),
        );
      }
    }

    if (ids("allocation").length) {
      const rows = await tx.allocation.findMany({
        where: { id: { in: ids("allocation") } },
        include: { order: orderSel, movement: { select: { partyId: true, allocCurrency: true, voidedAt: true } } },
      });
      for (const a of rows)
        out.push(
          allocationPlan(
            {
              id: a.id,
              ref: numberOf(a),
              target: a.target as "order" | "purchase" | "refund" | "fee",
              partyId: a.movement.partyId!,
              later: a.later,
              amountMinor: decimalToMinor(a.amount),
              bankChargesMinor: decimalToMinor(a.bankCharges),
              currency: a.movement.allocCurrency,
              order: a.order ? { id: a.order.id, refNo: a.order.refNo, rate: rateOf(a.order) } : null,
              on: fromDbDate(a.on),
              note: a.note,
              movementVoided: !!a.movement.voidedAt,
              voided: this.voidOf(a.voidedAt, a.voidReason),
            },
            ctx,
          ),
        );
    }

    if (ids("expense").length) {
      const rows = await tx.expense.findMany({
        where: { id: { in: ids("expense") } },
        include: {
          paidBy: { select: { id: true, name: true } },
          order: {
            select: {
              ...orderSel.select,
              status: true,
              cancellation: { select: { supplierMoney: true } },
              lines: {
                where: { supplierId: { not: null }, supplierUnitPrice: { not: null }, supplierCurrency: { not: null } },
                select: { supplierId: true, supplierCurrency: true },
              },
            },
          },
        },
      });
      for (const e of rows) {
        const currencies = new Map<string, string[]>();
        for (const l of e.order?.lines ?? []) {
          const list = currencies.get(l.supplierId!) ?? [];
          if (!list.includes(l.supplierCurrency!)) list.push(l.supplierCurrency!);
          currencies.set(l.supplierId!, list);
        }
        out.push(
          expensePlan(
            {
              id: e.id,
              category: e.category,
              description: e.description,
              amountMinor: decimalToMinor(e.amount),
              currency: e.currency,
              rate: e.rate.toString(),
              spentOn: fromDbDate(e.spentOn),
              customerId: e.customerId,
              supplierId: e.supplierId,
              paidBy: e.paidBy,
              accountId: e.accountId,
              borneBy: e.borneBy,
              ownMoney: e.ownMoney,
              payLater: e.payLater,
              payee: e.payee,
              repaidOn: fromDbDateOrNull(e.repaidOn),
              repaidAccountId: e.repaidAccountId,
              order: e.order && {
                ...orderOf(e.order),
                cancelled: e.order.status === "cancelled",
                lossOnCancel: e.order.cancellation?.supplierMoney === "loss",
                supplierCurrencies: currencies,
              },
              step: e.step,
              voided: this.voidOf(e.voidedAt, e.voidReason),
            },
            ctx,
          ),
        );
      }
    }

    return out;
  }

  /** The opening balances of these accounts (after what is posted on them before their opening day). */
  async openingPlans(tx: Tx, accountIds: string[], ctx: RuleCtx): Promise<DocPlan[]> {
    if (!accountIds.length) return [];
    const accounts = await tx.moneyAccount.findMany({ where: { id: { in: accountIds } } });
    if (!accounts.length) return [];
    const before = await tx.$queryRaw<{ id: string; minor: string }[]>`
      select a.id, coalesce(sum(l.debit - l.credit), 0)::text as minor
        from money_accounts a
        join ledger_entries l on l.account = 'money:' || a.id::text and l.date < a.opening_on and l.source_type <> 'account'
       where a.id = any(${accounts.map((a) => a.id)}::uuid[])
       group by a.id`;
    const sums = new Map(before.map((b) => [b.id, decimalToMinor(b.minor as never)]));
    return accounts.map((a) =>
      openingPlan(
        {
          id: a.id,
          name: a.name,
          currency: a.currency,
          openingMinor: decimalToMinor(a.openingBalance),
          openingOn: fromDbDate(a.openingOn),
          beforeMinor: sums.get(a.id) ?? 0,
        },
        ctx,
      ),
    );
  }

  /** Exchange differences of the orders and supplier parts touched (from what is posted on them now). */
  async fxPlans(tx: Tx, touched: Touched, ctx: RuleCtx): Promise<DocPlan[]> {
    const out: DocPlan[] = [];
    const orderIds = [...touched.orders];
    if (orderIds.length) {
      const orders = await tx.order.findMany({
        where: { id: { in: orderIds } },
        select: { id: true, refNo: true, customerId: true, currency: true },
      });
      const sums = await tx.$queryRaw<{ orderId: string; minor: string; base: string; n: number; last: Date | null }[]>`
        select l.order_id as "orderId", sum(l.debit - l.credit)::text as minor, sum(l.debit_base - l.credit_base)::text as base, count(*)::int as n, max(l.date) as last
          from ledger_entries l join orders o on o.id = l.order_id
         where l.order_id = any(${orderIds}::uuid[]) and l.account = 'customer:' || o.customer_id::text and l.currency = o.currency and l.source_type <> 'fx_order'
         group by l.order_id`;
      const by = new Map(sums.map((s) => [s.orderId, s]));
      for (const o of orders) {
        const s = by.get(o.id);
        out.push(
          fxPlan(
            "fx_order",
            o.id,
            {
              account: ledgerAccount.customer(o.customerId),
              currency: o.currency,
              dims: { orderId: o.id, customerId: o.customerId, supplierId: null, userId: null },
              ref: o.refNo,
              memo: `Exchange difference on ${o.refNo}`,
            },
            {
              minor: s ? decimalToMinor(s.minor as never) : 0,
              baseMinor: s ? decimalToMinor(s.base as never) : 0,
              rows: s?.n ?? 0,
              lastDate: s?.last ? fromDbDate(s.last) : null,
            },
            ctx.main,
          ),
        );
      }
    }
    const parts = [...touched.supplierParts].map((k) => k.split(":") as [string, string, string]);
    if (parts.length) {
      const orderIdsF = [...new Set(parts.map((p) => p[0]))];
      const [orders, sums, refs] = await Promise.all([
        tx.order.findMany({ where: { id: { in: orderIdsF } }, select: { id: true, refNo: true, customerId: true } }),
        tx.$queryRaw<{ orderId: string; account: string; currency: string; minor: string; base: string; n: number; last: Date | null }[]>`
          select order_id as "orderId", account, currency, sum(debit - credit)::text as minor, sum(debit_base - credit_base)::text as base, count(*)::int as n, max(date) as last
            from ledger_entries
           where order_id = any(${orderIdsF}::uuid[]) and account like 'supplier:%' and source_type <> 'fx_supplier'
           group by 1, 2, 3`,
        tx.$queryRaw<{ sourceId: string; ref: string }[]>`
          select distinct on (source_id) source_id as "sourceId", ref from ledger_entries
           where source_type = 'purchase_order' and split_part(source_id, ':', 1) = any(${orderIdsF}::text[])
           order by source_id, entry_no desc`,
      ]);
      const ordersById = new Map(orders.map((o) => [o.id, o]));
      const sumOf = new Map(sums.map((s) => [`${s.orderId}:${s.account.slice("supplier:".length)}:${s.currency}`, s]));
      const refOf = new Map(refs.map((r) => [r.sourceId, r.ref]));
      for (const [orderId, supplierId, currency] of parts) {
        const o = ordersById.get(orderId);
        if (!o) continue;
        const s = sumOf.get(`${orderId}:${supplierId}:${currency}`);
        out.push(
          fxPlan(
            "fx_supplier",
            `${orderId}:${supplierId}:${currency}`,
            {
              account: ledgerAccount.supplier(supplierId),
              currency,
              dims: { orderId, customerId: o.customerId, supplierId, userId: null },
              ref: refOf.get(`${orderId}:${supplierId}`) ?? o.refNo,
              memo: `Exchange difference on what we paid for ${o.refNo}`,
            },
            {
              minor: s ? decimalToMinor(s.minor as never) : 0,
              baseMinor: s ? decimalToMinor(s.base as never) : 0,
              rows: s?.n ?? 0,
              lastDate: s?.last ? fromDbDate(s.last) : null,
            },
            ctx.main,
          ),
        );
      }
    }
    return out;
  }
}
