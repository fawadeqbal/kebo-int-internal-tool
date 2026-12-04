import { Injectable } from "@nestjs/common";
import { livePurchase, livePart, decimalToMinor, fromDbDateOrNull, toDbDate } from "@kebo/database";
import { fromMinor, orderMoney, type Minor } from "@kebo/money";
import {
  shippedOnOf,
} from "@kebo/shared";
import { LimitsService } from "../../common/company/limits.service";
import { PrismaService } from "../../database/prisma.service";
import { convert, costingsOf, MainMoney, paysBasis } from "./order-money";
import type { SessionUser } from "../../common/auth/session-user";
import { SettingsService } from "../settings/settings.service";
import { MoneyService } from "./money.service";

/** The profit and loss for a year, month by month. */
@Injectable()
export class ProfitAndLossService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly limits: LimitsService,
    private readonly money: MoneyService,
  ) {}

  /**
   * The company's profit & loss for a year, month by month, in the main currency.
   * - Earned: an order counts in the month it shipped — the part of its value
   *   whose lines have a cost, less the supplier cost of its goods, the costs to
   *   reach the basis it was sold on, its expenses and the bank charges on its
   *   payments; less the general expenses of the month. Value on lines without a
   *   cost is shown apart, never as profit. Expenses on a cancelled order are
   *   general expenses of the month they were spent.
   * - Cash: what came in from customers that month (what arrived, without the
   *   bank charges), less what was paid to suppliers and all expenses paid that month.
   * Orders are turned into the main currency at the rate stored on them.
   */
  async profitAndLoss(user: SessionUser, year: number) {
    this.money.assertExpenses(user);
    // Profit after expenses: needs the expenses feature as well as Insights.
    await this.limits.require("expenses");
    const { sales } = await this.settings.get();
    const main = sales.currency;
    const from = toDbDate(`${year}-01-01`);
    const to = toDbDate(`${year}-12-31`);
    const fx = new MainMoney(main, sales.exchangeRates);
    const rated = { currency: true, mainCurrency: true, mainRate: true } as const;

    const [shipped, payments, supplierPaid, expenses] = await Promise.all([
      this.prisma.db.order.findMany({
        // Shipped this year: the earliest day one of its shipments left (narrowed below).
        where: { status: { not: "cancelled" }, shipments: { some: { departedOn: { gte: from, lte: to } } } },
        select: {
          id: true,
          refNo: true,
          ...rated,
          total: true,
          shipments: { select: { departedOn: true } },
          customer: { select: { name: true } },
          // Only those borne by us: the customer pays the others back, or they come off what we owe a supplier.
          expenses: { where: { voidedAt: null, borneBy: "us" }, select: { amount: true, rate: true, category: true } },
          allocations: { where: livePart, select: { bankCharges: true } },
        },
      }),
      // What paid orders when it arrived (from credit later: no cash moved).
      this.prisma.db.allocation
        .findMany({
          where: { ...livePart, later: false, on: { gte: from, lte: to } },
          select: { amount: true, bankCharges: true, on: true, order: { select: { status: true, ...rated } } },
        })
        .then((rows) => rows.map((a) => ({ ...a, paidOn: a.on, order: a.order! }))),
      // What we paid suppliers (in what was paid, at its rate to the order's currency).
      this.prisma.db.allocation
        .findMany({
          where: { ...livePurchase, on: { gte: from, lte: to } },
          select: { share: true, on: true, movement: { select: { rate: true } }, purchaseOrder: { select: rated } },
        })
        .then((rows) => rows.map((a) => ({ amount: a.share, rate: a.movement.rate, paidOn: a.on, order: a.purchaseOrder! }))),
      this.prisma.db.expense.findMany({
        where: { voidedAt: null, spentOn: { gte: from, lte: to } },
        select: { amount: true, rate: true, spentOn: true, payLater: true, orderId: true, order: { select: { status: true } } },
      }),
    ]);
    // Bills known before they were paid: a cost in the month they are dated, cash in the month they were paid.
    const billsPaid = await this.prisma.db.expense.findMany({
      where: { voidedAt: null, payLater: true, repaidOn: { gte: from, lte: to } },
      select: { amount: true, rate: true, repaidOn: true },
    });
    const costings = await costingsOf(
      this.prisma.db,
      shipped.map((o) => ({ id: o.id, totalMinor: decimalToMinor(o.total) })),
    );

    const months = Array.from({ length: 12 }, (_, i) => ({
      month: `${year}-${String(i + 1).padStart(2, "0")}`,
      earned: {
        revenue: 0,
        costedRevenue: 0,
        goodsCost: 0,
        basisCost: 0,
        orderExpenses: 0,
        bankCharges: 0,
        generalExpenses: 0,
        orders: 0,
        uncostedRevenue: 0,
      },
      cash: { in: 0, suppliers: 0, expenses: 0 },
    }));
    const rowOf = (d: Date) => months[d.getUTCMonth()]!;
    const profitOf = (e: (typeof months)[number]["earned"]) =>
      e.costedRevenue - e.goodsCost - e.basisCost - e.orderExpenses - e.bankCharges - e.generalExpenses;

    const orderRows: {
      id: string;
      refNo: string;
      customer: string;
      month: string;
      revenue: number;
      uncostedRevenue: number;
      goodsCost: number;
      basisCost: number;
      expenses: number;
      profit: number;
    }[] = [];
    for (const o of shipped) {
      const on = shippedOnOf(o.shipments.map((s) => ({ departedOn: fromDbDateOrNull(s.departedOn) })));
      if (!on || on < `${year}-01-01` || on > `${year}-12-31`) continue;
      const m = rowOf(toDbDate(on));
      const c = costings.get(o.id)!;
      const inMain = (minor: Minor) => fx.order(minor, o);
      const exp = o.expenses.reduce((t, e) => t + convert(decimalToMinor(e.amount), Number(e.rate)), 0);
      const basisPaid = o.expenses
        .filter((e) => paysBasis(e.category))
        .reduce((t, e) => t + convert(decimalToMinor(e.amount), Number(e.rate)), 0);
      const bank = inMain(o.allocations.reduce((t, p) => t + decimalToMinor(p.bankCharges), 0));
      const revenue = inMain(c.revenueMinor);
      const costedRevenue = inMain(c.costedRevenueMinor);
      const goodsCost = inMain(c.goodsCostMinor);
      const basisCost = inMain(c.basisCostMinor);
      const p = orderMoney({
        revenueMinor: revenue,
        costedRevenueMinor: costedRevenue,
        goodsCostMinor: goodsCost,
        basisCostMinor: basisCost,
        receivedMinor: 0,
        supplierPaidMinor: 0,
        expensesMinor: exp,
        basisPaidMinor: basisPaid,
        bankChargesMinor: bank,
      });
      m.earned.revenue += revenue;
      m.earned.costedRevenue += costedRevenue;
      m.earned.uncostedRevenue += revenue - costedRevenue;
      m.earned.goodsCost += goodsCost;
      m.earned.basisCost += basisCost;
      m.earned.orderExpenses += p.expensesCountedMinor;
      m.earned.bankCharges += bank;
      m.earned.orders += 1;
      orderRows.push({
        id: o.id,
        refNo: o.refNo,
        customer: o.customer.name,
        month: m.month,
        revenue,
        uncostedRevenue: revenue - costedRevenue,
        goodsCost,
        basisCost,
        expenses: p.expensesCountedMinor + bank,
        profit: p.expectedMinor,
      });
    }
    for (const e of expenses) {
      const inMain = convert(decimalToMinor(e.amount), Number(e.rate));
      // The company's own, or spent on an order that was then cancelled: a general expense of the month.
      if (!e.orderId || e.order?.status === "cancelled") rowOf(e.spentOn).earned.generalExpenses += inMain;
      if (!e.payLater) rowOf(e.spentOn).cash.expenses += inMain;
    }
    for (const e of billsPaid) rowOf(e.repaidOn!).cash.expenses += convert(decimalToMinor(e.amount), Number(e.rate));
    for (const p of payments) {
      // Cash in is what arrived; bank charges never reached us.
      rowOf(p.paidOn).cash.in += fx.order(decimalToMinor(p.amount), p.order);
      // Bank charges on a cancelled order's payments: a general cost of the month (no shipped order carries them).
      if (p.order.status === "cancelled")
        rowOf(p.paidOn).earned.bankCharges += fx.order(decimalToMinor(p.bankCharges), p.order);
    }
    for (const p of supplierPaid) rowOf(p.paidOn).cash.suppliers += fx.order(convert(decimalToMinor(p.amount), Number(p.rate)), p.order);

    const money = (n: number) => fromMinor(n);
    const earnedView = (e: (typeof months)[number]["earned"]) => ({
      orders: e.orders,
      revenue: money(e.revenue),
      /** The part of the value with a cost recorded: profit is worked out on it alone. */
      costedRevenue: money(e.costedRevenue),
      /** Value without a cost recorded: left out of profit. */
      uncostedRevenue: money(e.uncostedRevenue),
      goodsCost: money(e.goodsCost),
      /** Costs to reach the basis sold on (to the port, freight…), planned on the accepted option. */
      basisCost: money(e.basisCost),
      orderExpenses: money(e.orderExpenses),
      /** Taken by banks from customers' payments. */
      bankCharges: money(e.bankCharges),
      generalExpenses: money(e.generalExpenses),
      profit: money(profitOf(e)),
    });
    const rows = months.map((m) => ({
      month: m.month,
      earned: earnedView(m.earned),
      cash: {
        in: money(m.cash.in),
        suppliers: money(m.cash.suppliers),
        expenses: money(m.cash.expenses),
        net: money(m.cash.in - m.cash.suppliers - m.cash.expenses),
      },
    }));
    const total = months.reduce(
      (t, m) => {
        for (const k of Object.keys(t.earned) as (keyof typeof t.earned)[]) t.earned[k] += m.earned[k];
        for (const k of Object.keys(t.cash) as (keyof typeof t.cash)[]) t.cash[k] += m.cash[k];
        return t;
      },
      {
        earned: {
          revenue: 0,
          costedRevenue: 0,
          goodsCost: 0,
          basisCost: 0,
          orderExpenses: 0,
          bankCharges: 0,
          generalExpenses: 0,
          orders: 0,
          uncostedRevenue: 0,
        },
        cash: { in: 0, suppliers: 0, expenses: 0 },
      },
    );
    return {
      year,
      currency: main,
      months: rows,
      total: {
        earned: earnedView(total.earned),
        cash: {
          in: money(total.cash.in),
          suppliers: money(total.cash.suppliers),
          expenses: money(total.cash.expenses),
          net: money(total.cash.in - total.cash.suppliers - total.cash.expenses),
        },
      },
      orders: orderRows
        .sort((a, b) => b.profit - a.profit)
        .map((o) => ({
          ...o,
          revenue: money(o.revenue),
          uncostedRevenue: money(o.uncostedRevenue),
          goodsCost: money(o.goodsCost),
          basisCost: money(o.basisCost),
          expenses: money(o.expenses),
          profit: money(o.profit),
        })),
      missingRates: fx.missingRates,
    };
  }
}
