import { Injectable } from "@nestjs/common";
import { liveFile, asSupplierPayment, purchasePart, livePart, decimalToMinor, fromDbDate, type Prisma, isSupplier } from "@kebo/database";
import { fromMinor, orderCosting, orderMoney, planTotalMinor, roundHalfAway } from "@kebo/money";
import {
  balanceTermsOf,
  customerMoney,
  paperNumber,
  BALANCE_TERMS_LABEL,
  can,
  planHow,
  plannedAndSpent,
  planStatus,
  planWhen,
  dueRuleWords,
  routeSummary,
  type ExpenseCategory,
} from "@kebo/shared";
import { daysBetween } from "@kebo/utils";
import { LimitsService } from "../../common/company/limits.service";
import { PrismaService } from "../../database/prisma.service";
import { convert, orderRate } from "./order-money";
import { fileView } from "../treasury/api";
import { supplierPlansOf } from "../billing/api";
import { chargedOf, supplierPositionOf, fxOf, positionOf } from "../billing/api";
import { termsOf } from "../billing/api";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { SettingsService } from "../settings/settings.service";
import { OrdersService } from "../orders/orders.service";
import { livePlanOf, requestsOfOrder, requestViewOf } from "../billing/api";
import { MoneyService } from "./money.service";
import { person, linesWithSupplier, type SupplierRow, expenseInclude } from "./expense-rows";

/** An order's money as its page shows it: the plan, what we owe and paid the suppliers, its expenses and profit. */
@Injectable()
export class OrderMoneyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly limits: LimitsService,
    private readonly orders: OrdersService,
    private readonly money: MoneyService,
  ) {}

  /**
   * Everything about an order's money: the plan (all who see the order), what
   * we owe and paid the suppliers (people who see costs), its expenses and
   * profit (managers).
   */
  async forOrder(user: SessionUser, orderId: string) {
    const base = await this.orders.load(user, orderId);
    const o = await this.prisma.db.order.findUniqueOrThrow({
      where: { id: orderId },
      include: {
        lines: linesWithSupplier,
        costs: true,
        receivables: { orderBy: { sortOrder: "asc" } },
        allocations: { where: livePart },
        supplierPaid: {
          where: purchasePart,
          orderBy: [{ on: "asc" }, { createdAt: "asc" }],
          include: {
            movement: { include: { party: { select: { id: true, name: true } }, paidBy: person, account: { select: { id: true, name: true } }, files: liveFile } },
          },
        },
        expenses: { orderBy: [{ spentOn: "asc" }, { createdAt: "asc" }], include: expenseInclude },
        paymentTerms: true,
      },
    });
    const s = await this.settings.get();
    const today = this.clock.today();
    const totalMinor = decimalToMinor(o.total);
    // Spent on the deal before it became this order (trips, samples, visits to suppliers): managers only.
    const dealExpenses = can(user, "expenses.manage")
      ? await this.prisma.db.expense.findMany({
          where: { inquiryId: o.inquiryId, orderId: null },
          include: expenseInclude,
          orderBy: [{ spentOn: "asc" }, { createdAt: "asc" }],
        })
      : [];
    const fx = fxOf(s, await this.limits.allows("expenses"));
    // Where the order stands with the customer: the same position as every screen and paper (charged expenses included).
    const position = positionOf(o, fx);
    const terms = termsOf(o);
    // The plan as it stands now: each instalment dated from its rule and the order's dates, named from its amount.
    const live = await livePlanOf(this.prisma.db, o.id);
    const plan = planStatus(live.items, position.settledMinor, today, s.reminders.dueSoonDays);
    // Each row as a payment request: sent or not (the copy kept), and the payments that paid it.
    const requests = await requestsOfOrder(this.prisma.db, o.id, this.clock.timeZone);
    const planSum = planTotalMinor(plan);
    const next = plan.find((p) => p.status !== "paid") ?? null;

    const seeCosts = can(user, "sourcing.manage");
    // Expenses are a plan feature: without it the order shows no costs (and no profit after them).
    const expensesOn = await this.limits.allows("expenses");
    const seeExpenses = can(user, "expenses.manage") && expensesOn;
    const orderPerMain = orderRate(o, s.sales.currency, s.sales.exchangeRates);
    const inOrder = (e: { amount: Prisma.Decimal; rate: Prisma.Decimal }) =>
      roundHalfAway(convert(decimalToMinor(e.amount), Number(e.rate)) * orderPerMain!);
    const liveAll = expensesOn ? o.expenses.filter((e) => !e.voidedAt) : [];

    // Charged to the customer: added to what they owe on this order (in its currency, at its own rate), as in the position.
    const charged = chargedOf(o, fx).filter((c) => c.minor !== null);
    const chargedMinor = position.chargedMinor;
    const dueMinor = position.dueMinor;

    // Suppliers: owed from the order's lines (with tax), less what we paid them and the expenses they bear: supplierPosition.
    // Each supplier payment as the order shows it (its part; the money facts from its entry).
    const supplierPaid = o.supplierPaid.map((a) => ({ ...asSupplierPayment(a), supplier: a.movement.party!, paidBy: a.movement.paidBy, account: a.movement.account }));
    const livePaid = supplierPaid.filter((p) => !p.voidedAt);
    const supplierRows = supplierPositionOf(o, fx);
    const supplierOf = new Map<string, SupplierRow>(o.lines.flatMap((l) => (l.supplier ? [[l.supplier.id, l.supplier] as const] : [])));
    for (const r of supplierRows)
      if (!supplierOf.has(r.supplierId))
        supplierOf.set(r.supplierId, await this.prisma.db.party.findUniqueOrThrow({ where: { ...isSupplier, id: r.supplierId }, select: { id: true, name: true, owner: person } }));
    const owed = new Map(supplierRows.map((r) => [r.key, r]));
    // For each counted supplier payment: paid so far to that supplier (same currency) and what is left after it.
    const supplierAfter = new Map<string, { paid: string; toPay: string }>();
    const running = new Map<string, number>();
    for (const p of livePaid) {
      const key = `${p.supplierId}:${p.currency}`;
      const sum = (running.get(key) ?? 0) + decimalToMinor(p.amount);
      running.set(key, sum);
      supplierAfter.set(p.id, { paid: fromMinor(sum), toPay: fromMinor(Math.max((owed.get(key)?.owedMinor ?? 0) - sum, 0)) });
    }
    const recorders = new Map(
      (
        await this.prisma.db.user.findMany({
          where: { id: { in: [...new Set(supplierPaid.map((p) => p.recordedById))] } },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u]),
    );
    const suppliers = supplierRows.map((r) => {
      const f = supplierOf.get(r.supplierId)!;
      return {
        supplier: { id: f.id, name: f.name },
        lookedAfterBy: f.owner,
        currency: r.currency,
        lines: r.lines,
        owed: fromMinor(r.owedMinor),
        /** Paid, with the expenses the supplier bears (taken off what we owe it). */
        paid: fromMinor(r.settledMinor),
        takenOff: fromMinor(r.takenOffMinor),
        toPay: fromMinor(r.toPayMinor),
        /** Paid more than its prices add up to (extra work, or a price that changed). */
        overpaid: r.overpaidMinor > 0 ? fromMinor(r.overpaidMinor) : null,
      };
    });

    // Profit, in the order's currency: expenses (kept in the main currency) come back at the order's own rate.
    // Only those borne by us cut it: the customer pays the others back, or they come off what we owe a supplier.
    const liveExpenses = liveAll.filter((e) => e.borneBy === "us");
    const expensesMinor = orderPerMain === null ? null : liveExpenses.reduce((t, e) => t + inOrder(e), 0);
    // Freight and the like pay for their own planned cost first (per planned step, as on the Costs page).
    const basisPaidMinor =
      orderPerMain === null
        ? 0
        : plannedAndSpent(
            o.costs.map((c) => ({ step: c.step, costMinor: decimalToMinor(c.cost) })),
            liveExpenses.map((e) => ({ category: e.category as ExpenseCategory, minor: inOrder(e) })),
          ).coveredMinor;
    const beforeSaleMinor = orderPerMain === null ? null : dealExpenses.filter((e) => !e.voidedAt).reduce((t, e) => t + inOrder(e), 0);
    const supplierPaidMinor = livePaid.reduce((t, p) => t + convert(decimalToMinor(p.amount), Number(p.rate)), 0);
    const costing = orderCosting(
      o.lines.map((l) => ({
        lineTotalMinor: decimalToMinor(l.lineTotal),
        quantity: l.quantity.toString(),
        unitCostMinor: l.unitCost === null ? null : decimalToMinor(l.unitCost),
      })),
      totalMinor,
      o.costs.reduce((t, c) => t + decimalToMinor(c.cost), 0),
    );
    const profit =
      expensesMinor === null
        ? null
        : orderMoney({
            ...costing,
            receivedMinor: position.receivedMinor,
            supplierPaidMinor,
            expensesMinor,
            expensesUnpaidMinor: liveExpenses.filter((e) => e.payLater && !e.repaidOn).reduce((t, e) => t + inOrder(e), 0),
            basisPaidMinor,
            bankChargesMinor: position.bankChargesMinor,
            beforeSaleMinor: beforeSaleMinor ?? 0,
          });
    const netMinor = profit ? profit.netMinor : 0;

    return {
      orderId: o.id,
      refNo: o.refNo,
      currency: o.currency,
      total: fromMinor(totalMinor),
      // The terms the route now means (as accepted until a route is chosen).
      terms: BALANCE_TERMS_LABEL[balanceTermsOf(terms, o.balanceTerms)],
      /** How the customer pays, from the route ("LC, deferred 90 days"); null until chosen. */
      route: { route: terms.route, summary: routeSummary(terms) },
      received: fromMinor(position.settledMinor),
      /** Still due: the order total and what was charged to the customer, less what came in. */
      due: fromMinor(dueMinor),
      /** Expenses charged to the customer on this order: "Charged to you: …" lines. */
      charged: charged.map((c) => ({ id: c.expense.id, description: c.expense.description, spentOn: fromDbDate(c.expense.spentOn), amount: fromMinor(c.minor!) })),
      chargedTotal: fromMinor(chargedMinor),
      plan: {
        items: plan.map((p) => ({
          id: p.id,
          /** Its payment request's number (PR-2026-0031-2): the invoice's number (Billing). */
          number: paperNumber(o.refNo, "payment-request", p.requestNo),
          label: p.label,
          amount: fromMinor(p.amountMinor),
          dueOn: p.dueOn,
          paid: fromMinor(p.paidMinor),
          open: fromMinor(p.openMinor),
          status: p.status,
          /** deposit | balance (built from the route), null when typed by hand. */
          part: p.part,
          /** "T/T", "LC, deferred 90 days". */
          how: planHow(p.part, terms),
          /** fixed | on_ready | on_ship_plus_days | after_papers (null: no date yet); the date is worked out from it. */
          dueRule: p.dueRule,
          dueDays: p.dueDays,
          /** "on the ready date", "14 days after shipping": the rule in words (a fixed date: null). */
          rule: dueRuleWords(p),
          /** When an undated part falls due ("90 days after the papers"). */
          when: p.dueOn ? null : planWhen(p, terms) || null,
          /** The row as a payment request: not sent, sent (how, when, by whom, which revision), part paid, paid; its receipts. */
          request: requestViewOf(p, requests),
          /** Days past its due date while still open (0: not late). */
          late: p.openMinor > 0 && p.dueOn && p.dueOn < today ? daysBetween(p.dueOn, today) : 0,
        })),
        /** Requests that were sent and whose row is no longer in the plan: cancelled, kept as they were sent. */
        cancelled: requests.gone.map((g) => ({ paperId: g.paperId, ref: g.ref, number: g.number, revision: g.revision, sentOn: g.sentOn, amount: g.amount, label: g.label })),
        /** May send a request to the customer (kept as sent). */
        canSend: (can(user, "orders.update") || can(user, "documents.manage")) && o.status !== "cancelled",
        /** The order's dates the rules read (the ready date: the latest supplier's). */
        dates: live.dates,
        /** The instalments must add up to the order total; a different sum is shown as a problem to fix. */
        matchesTotal: planSum === totalMinor,
        difference: fromMinor(totalMinor - planSum),
        next: next && { label: next.label, open: fromMinor(next.openMinor), dueOn: next.dueOn, status: next.status },
        canEdit: can(user, "orders.update") && o.status !== "cancelled",
      },
      suppliers: seeCosts
        ? {
            rows: suppliers,
            /** Where the customer's money for this order stands, for the person paying its suppliers (by the route). */
            customer: customerMoney({ totalMinor: position.owedMinor, receivedMinor: position.settledMinor, depositMinor: position.depositMinor, route: terms.route }),
            payments: supplierPaid.map((p) => ({
              id: p.id,
              supplier: p.supplier,
              recordedBy: recorders.get(p.recordedById) ?? null,
              recordedAt: p.createdAt,
              /** Set when it was changed after it was recorded. */
              changedAt: p.updatedAt.getTime() - p.createdAt.getTime() > 2000 ? p.updatedAt : null,
              /** When its entry last changed: a change sends it back (If-Match), so it never overwrites someone else's. */
              updatedAt: p.updatedAt,
              /** Paid to this supplier so far and still to pay (in this currency) once this payment counted. */
              after: supplierAfter.get(p.id) ?? null,
              kind: p.kind,
              amount: p.amount.toFixed(2),
              currency: p.currency,
              rate: Number(p.rate),
              /** In the order's currency at the rate used. */
              inOrderCurrency: fromMinor(convert(decimalToMinor(p.amount), Number(p.rate))),
              paidOn: fromDbDate(p.paidOn),
              method: p.method,
              paidBy: p.paidBy,
              reference: p.reference,
              note: p.note,
              account: p.account,
              voided: p.voidedAt ? { at: p.voidedAt, reason: p.voidReason } : null,
              /** A photo or PDF proving it (bank slip, the supplier's receipt). */
              file: fileView(p),
            })),
            canRecord: can(user, "payments.record") && o.status !== "cancelled",
            /** Each supplier's payment plan (advance on order, balance on the ready date) with what is paid on each part. */
            plans: await supplierPlansOf(this.prisma.db, o.id, s.sales.supplierAdvancePercent, today, s.reminders.dueSoonDays, fx),
            canPlan: can(user, "sourcing.manage") && o.status !== "cancelled",
          }
        : null,
      expenses: seeExpenses ? o.expenses.map((e) => this.money.expenseView(e)) : null,
      /** Spent on the deal before the order (not part of the order's own expenses). */
      dealExpenses: seeExpenses ? dealExpenses.map((e) => this.money.expenseView(e)) : null,
      deal: { id: o.inquiryId },
      profit:
        seeExpenses && profit
          ? {
              revenue: fromMinor(totalMinor),
              /** The part of the order value whose lines have a cost: profit is worked out on it alone. */
              costedRevenue: fromMinor(costing.costedRevenueMinor),
              /** Order value on lines without a cost: never counted as profit, shown apart. */
              uncostedRevenue: fromMinor(costing.uncostedRevenueMinor),
              goodsCost: fromMinor(costing.goodsCostMinor),
              /** Costs to reach the basis it was sold on (to the port, freight…), from the accepted option. */
              basisCost: fromMinor(costing.basisCostMinor),
              basisCosts: o.costs.map((c) => ({
                step: c.step,
                amount: c.amount.toFixed(2),
                currency: c.currency,
                cost: c.cost.toFixed(2),
                note: c.note,
              })),
              /** All its expenses (cash), and those counted in profit: freight paid for the planned costs is counted there once. */
              expenses: fromMinor(expensesMinor!),
              expensesCounted: fromMinor(profit.expensesCountedMinor),
              /** Taken by banks from the customer's payments: a cost. */
              bankCharges: fromMinor(position.bankChargesMinor),
              /** Profit on the quote: the costed revenue less the goods and the planned basis costs. */
              grossOnQuote: fromMinor(profit.grossOnQuoteMinor),
              /** Profit now expected (the Costs page's "expected"): also less our expenses beyond the plan and the bank charges. */
              expected: fromMinor(profit.expectedMinor),
              /** The same figure under its older name. */
              earned: fromMinor(profit.expectedMinor),
              /** Spent on the deal before the sale, and the profit once that is taken off too. */
              beforeSale: fromMinor(beforeSaleMinor ?? 0),
              net: fromMinor(netMinor),
              netMarginPercent: costing.costedRevenueMinor > 0 ? roundHalfAway((netMinor / costing.costedRevenueMinor) * 1000) / 10 : null,
              marginPercent: profit.marginPercent,
              coveragePercent: profit.coveragePercent,
              received: fromMinor(position.receivedMinor),
              supplierPaid: fromMinor(supplierPaidMinor),
              cash: fromMinor(profit.cashMinor),
            }
          : null,
      missingRate: seeExpenses && expensesMinor === null ? o.currency : null,
      cancelled: base.status === "cancelled",
    };
  }
}
