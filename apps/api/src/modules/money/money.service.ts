import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { decimalToMinor, fromDbDate, toDbDate, type Prisma, isCustomer, isSupplier } from "@kebo/database";
import { formatMinor, fromMinor, fxRate, toMinor, type Minor } from "@kebo/money";
import {
  can,
  STEP_OF_CATEGORY,
  type ExpenseBearer,
  type ExpenseCategory,
  type ExpenseInput,
  type FlowStep,
  type RepayInput,
} from "@kebo/shared";
import { daysBetween, DomainError, ForbiddenError, monthEnd, NotFoundError, type ISODate } from "@kebo/utils";
import { LimitsService } from "../../common/company/limits.service";
import { removeProof, setProof } from "../../common/storage/proofs";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { safeFileName, StorageService } from "../../common/storage/storage.service";
import { checkAccount } from "../treasury/api";
import { convert } from "./order-money";
import { AuditService } from "../../common/audit/audit.service";
import { requireReason } from "../../common/audit/reason";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { SettingsService } from "../settings/settings.service";
import { OrdersService } from "../orders/orders.service";
import { LedgerPosting } from "../ledger/posting.service";
import { person, expenseInclude, type ExpenseRow } from "./expense-rows";

const RECEIPT_EXTENSIONS = new Set(["pdf", "jpg", "jpeg", "png", "webp", "gif", "heic"]);

/**
 * Money around orders and the company (Step 2):
 * - the customer's payment plan on each order (instalments, ticked off as money comes in);
 * - what we owe each supplier for an order, and what we paid it;
 * - expenses, for an order, spent on a customer or for the company, with receipts (managers and the super admin only);
 * - profit & loss per order and per month, earned and cash.
 */
@Injectable()
export class MoneyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly orders: OrdersService,
    private readonly storage: StorageService,
    private readonly limits: LimitsService,
    private readonly ledger: LedgerPosting,
  ) {}

  /** Whether the person may open an expense's receipt: those who see expenses. */
  mayOpenReceipt(user: SessionUser) {
    this.assertExpenses(user);
  }

  assertExpenses(user: SessionUser) {
    if (!can(user, "expenses.manage")) throw new ForbiddenError("Only managers can see expenses and profit.");
  }

  /**
   * Units of `from` per one unit of `to`: always 1 for the same currency
   * (whatever was sent); else the rate given, or Settings when none is. A
   * missing rate is refused, never taken as 1:1.
   */
  async rateFor(from: string, to: string, given: number | null | undefined) {
    if (from === to) return 1;
    if (given) return given;
    const { sales } = await this.settings.get();
    const r = fxRate(from, to, sales.currency, sales.exchangeRates);
    if (r === null) throw new DomainError(`There is no exchange rate for ${from} in Settings. Enter the rate (${from} per 1 ${to}).`);
    return r;
  }

  /** On a change: the rate sent; else the one used before while the currency stays; else Settings (rateFor). */
  keptRate(input: { currency: string; rate?: number | null }, before: { currency: string; rate: Prisma.Decimal }) {
    return input.rate ?? (input.currency === before.currency ? Number(before.rate) : null);
  }

  async activePerson(id: string | null | undefined) {
    if (!id) return null;
    const u = await this.prisma.db.user.findFirst({ where: { id, isActive: true } });
    if (!u) throw new DomainError("Choose an active person from the team.");
    return id;
  }

  /* ---------------------------------------------------------------- expenses */

  expenseView(e: ExpenseRow) {
    return {
      id: e.id,
      order: e.order ?? null,
      orderId: e.orderId,
      customer: e.customer ?? null,
      deal: e.inquiry ?? null,
      supplier: e.supplier ?? null,
      account: e.account ?? null,
      category: e.category,
      description: e.description,
      amount: e.amount.toFixed(2),
      currency: e.currency,
      rate: Number(e.rate),
      /** In the main currency at the rate used. */
      inMain: fromMinor(convert(decimalToMinor(e.amount), Number(e.rate))),
      spentOn: fromDbDate(e.spentOn),
      paidBy: e.paidBy,
      reference: e.reference,
      note: e.note,
      receipt: e.files[0] ? { id: e.files[0].id, name: e.files[0].fileName, type: e.files[0].mimeType, size: e.files[0].size } : null,
      /** The order's step it belongs to. */
      step: (e.step as FlowStep | null) ?? null,
      borneBy: e.borneBy as ExpenseBearer,
      /** Paid by `paidBy` from their own money, and when we paid it back (from which account). */
      ownMoney: e.ownMoney,
      /** A bill known before it was paid, who it is owed to, and what made it (a shipment's freight or insurance). */
      payLater: e.payLater,
      payee: e.payee,
      source: e.source,
      /** A cost of the company that comes every month, and the chain its months share. */
      repeats: e.repeats,
      repeatKey: e.repeatKey,
      /** When what was owed (own money, or a bill) was paid, and from which account. */
      repaid: e.repaidOn ? { on: fromDbDate(e.repaidOn), account: e.repaidAccount ?? null } : null,
      recordedAt: e.createdAt,
      /** When it last changed: a change sends it back (If-Match), so it never overwrites someone else's. */
      updatedAt: e.updatedAt,
      voided: e.voidedAt ? { at: e.voidedAt, reason: e.voidReason } : null,
    };
  }

  /**
   * Expenses for a period with their totals: ?from=&to= (dates), ?orderId=,
   * ?customerId=, ?category=, ?kind=order|customer|general (general: the
   * company's own, on no customer). The breakdown by kind leaves out the kind
   * filter and the one by customer the customer filter, so each still shows the
   * whole picture for the rest.
   */
  /** One expense as its lists show it (the payment page changes it with the same window). */
  async oneExpense(user: SessionUser, id: string) {
    this.assertExpenses(user);
    const e = await this.prisma.db.expense.findUnique({ where: { id }, include: expenseInclude });
    if (!e) throw new NotFoundError("Expense");
    return this.expenseView(e);
  }

  async listExpenses(
    user: SessionUser,
    q: {
      from?: ISODate;
      to?: ISODate;
      orderId?: string;
      inquiryId?: string;
      supplierId?: string;
      customerId?: string;
      category?: string;
      /** company: everything that is not a cost of one order (the company's own, and what is spent on customers and deals). */
      kind?: "order" | "customer" | "general" | "company";
      /** What it was for, the note or who was paid (the totals are then of what the search finds). */
      q?: string;
      /** The list comes a page at a time; the totals are always for the whole period. */
      page?: number;
      pageSize?: number;
      /**
       * none: only live costs are listed; only: only the removed ones (a list's Removed tab, as Payments has). Not
       * given: both, the removed crossed out. The totals never count removed costs.
       */
      removed?: "none" | "only";
    },
  ) {
    this.assertExpenses(user);
    const { sales } = await this.settings.get();
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 100;
    const orderBy: Prisma.ExpenseOrderByWithRelationInput[] = [{ spentOn: "desc" }, { createdAt: "desc" }];
    // Light rows for the totals (every expense of the period), full ones only for the page shown.
    const rows = await this.prisma.db.expense.findMany({
      where: {
        ...(q.inquiryId ? { inquiryId: q.inquiryId } : {}),
        ...(q.supplierId ? { supplierId: q.supplierId } : {}),
        ...(q.orderId
          ? { orderId: q.orderId }
          : q.kind === "order"
            ? { orderId: { not: null } }
            : q.kind === "customer"
              ? { customerId: { not: null } }
              : q.kind === "general"
                ? { customerId: null, orderId: null }
                : q.kind === "company"
                  ? { orderId: null }
                  : {}),
        ...(q.from || q.to ? { spentOn: { ...(q.from ? { gte: toDbDate(q.from) } : {}), ...(q.to ? { lte: toDbDate(q.to) } : {}) } } : {}),
        ...(q.q?.trim()
          ? {
              AND: [
                {
                  OR: [
                    { description: { contains: q.q.trim(), mode: "insensitive" as const } },
                    { note: { contains: q.q.trim(), mode: "insensitive" as const } },
                    { payee: { contains: q.q.trim(), mode: "insensitive" as const } },
                  ],
                },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        amount: true,
        rate: true,
        category: true,
        customerId: true,
        orderId: true,
        voidedAt: true,
        customer: { select: { id: true, name: true } },
      },
      orderBy,
    });
    type Light = (typeof rows)[number];
    const inMain = (e: Light) => convert(decimalToMinor(e.amount), Number(e.rate));
    const live = rows.filter((r) => !r.voidedAt);
    const byCustomerFilter = live.filter((e) => !q.customerId || e.customerId === q.customerId);
    const byCategoryFilter = live.filter((e) => !q.category || e.category === q.category);
    const shown = byCustomerFilter.filter((e) => !q.category || e.category === q.category);
    const sum = (list: Light[]) => list.reduce((t, e) => t + inMain(e), 0);

    const categories = new Map<string, { total: number; count: number }>();
    for (const e of byCustomerFilter) {
      const c = categories.get(e.category) ?? { total: 0, count: 0 };
      c.total += inMain(e);
      c.count += 1;
      categories.set(e.category, c);
    }
    const customers = new Map<string, { customer: { id: string; name: string }; total: number; count: number; orders: Set<string> }>();
    for (const e of byCategoryFilter) {
      if (!e.customer) continue;
      const c = customers.get(e.customer.id) ?? { customer: e.customer, total: 0, count: 0, orders: new Set<string>() };
      c.total += inMain(e);
      c.count += 1;
      if (e.orderId) c.orders.add(e.orderId);
      customers.set(e.customer.id, c);
    }
    return {
      currency: sales.currency,
      total: fromMinor(sum(shown)),
      count: shown.length,
      /** The company's own costs (on no customer) and the costs spent on customers, in what is shown. */
      company: fromMinor(sum(shown.filter((e) => !e.customerId))),
      customers: fromMinor(sum(shown.filter((e) => e.customerId))),
      byCategory: [...categories.entries()]
        .map(([category, c]) => ({ category, total: fromMinor(c.total), count: c.count }))
        .sort((a, b) => Number(b.total) - Number(a.total)),
      byCustomer: [...customers.values()]
        .map((c) => ({ customer: c.customer, total: fromMinor(c.total), count: c.count, orders: c.orders.size }))
        .sort((a, b) => Number(b.total) - Number(a.total)),
      /** The removed costs of the period (every kind), for a Removed tab. */
      removed: rows.filter((e) => e.voidedAt && (!q.customerId || e.customerId === q.customerId)).length,
      ...(await (async () => {
        const listed = rows.filter(
          (e) =>
            (!q.customerId || e.customerId === q.customerId) &&
            (!q.category || e.category === q.category) &&
            (q.removed === "none" ? !e.voidedAt : q.removed === "only" ? !!e.voidedAt : true),
        );
        const ids = listed.slice((page - 1) * pageSize, page * pageSize).map((e) => e.id);
        const full = ids.length
          ? await this.prisma.db.expense.findMany({ where: { id: { in: ids } }, include: expenseInclude, orderBy })
          : [];
        // Each cost's number (EX-2026-0213) is the one the ledger posted it under, as Payments shows it.
        const posted = ids.length
          ? await this.prisma.db.ledgerEntry.findMany({
              where: { sourceType: "expense", sourceId: { in: ids }, part: "" },
              select: { sourceId: true, ref: true },
              distinct: ["sourceId"],
            })
          : [];
        const number = new Map(posted.map((p) => [p.sourceId, p.ref]));
        /** `listed`: how many rows the list has (removed ones included unless `removed` says), for the page links. */
        return { page, pageSize, listed: listed.length, rows: full.map((e) => ({ ...this.expenseView(e), number: number.get(e.id) || null })) };
      })()),
    };
  }

  private async expenseData(
    user: SessionUser,
    input: ExpenseInput,
    keepAccount?: string | null,
    before?: { step: string | null; borneBy: string; ownMoney: boolean; payLater: boolean; payee: string | null; repeats: boolean; repeatKey: string | null; repaidOn: Date | null; repaidAccountId: string | null },
  ) {
    if (input.spentOn > this.clock.today()) throw new DomainError("The date cannot be in the future.");
    let order: { id: string; refNo: string } | null = null;
    let customerId = input.customerId ?? null;
    let inquiryId = input.inquiryId ?? null;
    if (input.orderId) {
      const o = await this.orders.load(user, input.orderId);
      if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
      if (customerId && customerId !== o.customerId) throw new DomainError(`Order ${o.refNo} is for another customer.`);
      if (inquiryId && inquiryId !== o.inquiryId) throw new DomainError(`Order ${o.refNo} is from another inquiry.`);
      order = { id: o.id, refNo: o.refNo };
      customerId = o.customerId;
      inquiryId = o.inquiryId;
    } else if (inquiryId) {
      const d = await this.prisma.db.inquiry.findFirst({
        where: { id: inquiryId, deletedAt: null },
        select: { refNo: true, customerId: true },
      });
      if (!d) throw new DomainError("That inquiry is not in the system any more.");
      if (customerId && customerId !== d.customerId) throw new DomainError(`Inquiry ${d.refNo} is for another customer.`);
      customerId = d.customerId;
    } else if (customerId) {
      const c = await this.prisma.db.party.findFirst({ where: { ...isCustomer, id: customerId, deletedAt: null }, select: { id: true } });
      if (!c) throw new DomainError("That customer is not in the system any more.");
    }
    if (input.supplierId) {
      const f = await this.prisma.db.party.findFirst({ where: { ...isSupplier, id: input.supplierId, deletedAt: null }, select: { id: true } });
      if (!f) throw new DomainError("That supplier is not in the system any more.");
    }
    // On an order: its step (left out on a change: kept; on a new one: the usual step of its kind) and who bears it.
    const step = order ? (input.step === undefined ? (before ? before.step : (STEP_OF_CATEGORY[input.category] ?? null)) : input.step) : null;
    const borneBy = input.borneBy ?? (before?.borneBy as ExpenseBearer | undefined) ?? "us";
    if (borneBy !== "us" && !order) throw new DomainError("Only an order's expense can be charged to the customer or the supplier.");
    if (borneBy === "supplier") {
      if (!input.supplierId) throw new DomainError("Choose the supplier that bears it.");
      const onOrder = await this.prisma.db.orderLine.count({ where: { orderId: order!.id, supplierId: input.supplierId } });
      if (!onOrder) throw new DomainError("That supplier has nothing on this order, so nothing can be taken off what we owe it.");
    }
    const ownMoney = input.ownMoney ?? before?.ownMoney ?? false;
    if (ownMoney && !input.paidById) throw new DomainError("Say who paid it from their own money.");
    // Known and not paid yet (a bill): it counts from its day and is owed until it is paid. Saying "own money" ends that.
    const payLater = !ownMoney && (input.payLater ?? before?.payLater ?? false);
    const owed = ownMoney || payLater;
    // Only a cost of the company itself (on no order, customer or deal) comes every month. Its chain is kept; a new one starts when it first repeats.
    const repeats = !order && !customerId && !inquiryId && (input.repeats ?? before?.repeats ?? false);
    let repeatKey = before?.repeatKey ?? null;
    if (!before && input.repeatKey) {
      if (!(await this.prisma.db.expense.count({ where: { repeatKey: input.repeatKey, voidedAt: null } }))) throw new DomainError("That repeating cost is not in the system any more.");
      repeatKey = input.repeatKey;
    }
    if (repeats && !repeatKey) repeatKey = randomUUID();
    const { sales } = await this.settings.get();
    return {
      order,
      data: {
        step,
        borneBy,
        ownMoney,
        payLater,
        payee: input.payee === undefined ? (before?.payee ?? null) : input.payee,
        repeats,
        repeatKey,
        // Owed (someone's own money, or a bill to pay later): no account of ours yet (paying it says which one).
        ...(owed ? {} : { repaidOn: null, repaidAccountId: null }),
        orderId: order?.id ?? null,
        customerId,
        inquiryId,
        supplierId: input.supplierId ?? null,
        category: input.category,
        description: input.description,
        amount: input.amount,
        currency: input.currency,
        rate: await this.rateFor(input.currency, sales.currency, input.rate),
        spentOn: toDbDate(input.spentOn),
        paidById: await this.activePerson(input.paidById),
        reference: input.reference,
        note: input.note,
        accountId: owed
          ? null
          : await checkAccount(this.prisma.db, input.accountId, input.currency, keepAccount, await this.limits.allows("cash_book")),
      },
    };
  }

  /**
   * The checks adding an expense runs, without adding it (an expense sent for approval): the date, the order
   * (seen by this person, not cancelled), the inquiry, customer, supplier, person and account named, the rate.
   * Returns the order it is on. Approving runs createExpense() itself.
   */
  async checkExpense(user: SessionUser, input: ExpenseInput) {
    return (await this.expenseData(user, input)).order;
  }

  async createExpense(user: SessionUser, input: ExpenseInput) {
    this.assertExpenses(user);
    const { order, data } = await this.expenseData(user, input);
    const e = await this.prisma.tx(async (tx) => {
      const row = await tx.expense.create({
        data: { ...data, recordedById: user.id },
        include: expenseInclude,
      });
      await this.expenseAudit(tx, user, row.id, order, `added ${input.description} ${formatMinor(toMinor(data.amount), input.currency)}`, "expense", {
        newValues: { step: data.step, borneBy: data.borneBy, ...(data.ownMoney ? { ownMoney: true } : {}), ...(data.payLater ? { payLater: true } : {}) },
      });
      await this.ledger.post(tx, [{ type: "expense", id: row.id }], { userId: user.id });
      return row;
    });
    return this.expenseView(e);
  }

  /** Order expenses are kept in the order's history, general ones under "expenses". */
  private async expenseAudit(
    tx: Tx,
    user: SessionUser,
    id: string,
    order: { id: string; refNo: string } | null,
    summary: string,
    action: string,
    extra: { reason?: string | null; oldValues?: Record<string, unknown>; newValues?: Record<string, unknown> } = {},
  ) {
    await this.audit.record(tx, {
      userId: user.id,
      action,
      entityType: order ? "order" : "expense",
      entityId: order?.id ?? id,
      summary: order ? `${order.refNo}: ${summary}` : summary,
      ...extra,
    });
  }

  private async findExpense(user: SessionUser, id: string) {
    this.assertExpenses(user);
    const e = await this.prisma.db.expense.findUnique({ where: { id }, include: expenseInclude });
    if (!e) throw new NotFoundError("Expense");
    if (e.voidedAt) throw new DomainError("This expense was removed.");
    return e;
  }

  /** Changing a recorded expense always says why. */
  async editExpense(user: SessionUser, id: string, input: ExpenseInput) {
    const e = await this.findExpense(user, id);
    this.notFollowing(e, "change");
    const reason = requireReason(input.reason, "payment", "a recorded expense changes");
    const { order, data } = await this.expenseData(user, { ...input, rate: this.keptRate(input, e) }, e.accountId, e);
    const row = await this.prisma.tx(async (tx) => {
      const updated = await tx.expense.update({
        where: { id },
        data,
        include: expenseInclude,
      });
      await this.expenseAudit(tx, user, id, order ?? e.order, `changed the expense "${e.description}"`, "expense_edit", {
        reason,
        oldValues: {
          amount: `${formatMinor(toMinor(e.amount), e.currency)}`,
          category: e.category,
          spentOn: fromDbDate(e.spentOn),
          order: e.order?.refNo ?? null,
          deal: e.inquiry?.refNo ?? null,
          customer: e.customer?.name ?? null,
          supplier: e.supplier?.name ?? null,
          description: e.description,
          borneBy: e.borneBy,
        },
        newValues: {
          step: data.step,
          borneBy: data.borneBy,
          amount: `${formatMinor(toMinor(data.amount), data.currency)}`,
          category: data.category,
          spentOn: input.spentOn,
          order: order?.refNo ?? null,
          deal: updated.inquiry?.refNo ?? null,
          customer: updated.customer?.name ?? null,
          supplier: updated.supplier?.name ?? null,
          description: data.description,
        },
      });
      await this.ledger.post(tx, [{ type: "expense", id }], { userId: user.id, reason });
      return updated;
    });
    return this.expenseView(row);
  }

  /** A cost the system keeps in step with a shipment follows it until it is paid: it is changed there, not here. */
  private notFollowing(e: { source: string | null; repaidOn: Date | null }, what: "change" | "remove") {
    if (e.source?.startsWith("shipment:") && !e.repaidOn)
      throw new DomainError(
        what === "change"
          ? "This cost comes from the shipment: change the freight or the insurance there, and it follows."
          : "This cost comes from the shipment: clear the freight or the insurance there, and it goes.",
      );
  }

  async voidExpense(user: SessionUser, id: string, reason: string) {
    const e = await this.findExpense(user, id);
    this.notFollowing(e, "remove");
    await this.prisma.tx(async (tx) => {
      await tx.expense.update({ where: { id }, data: { voidedAt: new Date(), voidReason: reason } });
      await this.expenseAudit(
        tx,
        user,
        id,
        e.order,
        `removed the expense "${e.description}" (${formatMinor(toMinor(e.amount), e.currency)})`,
        "expense_void",
        { reason, newValues: { step: e.step } },
      );
      await this.ledger.post(tx, [{ type: "expense", id }], { userId: user.id, reason });
    });
    return { ok: true };
  }

  /**
   * Paying what is owed on an expense: back to someone who paid it from their own money, or a bill that was
   * known and not paid yet. The day and the account it left from (same currency). It leaves "to pay".
   */
  async repayExpense(user: SessionUser, id: string, input: RepayInput) {
    const e = await this.findExpense(user, id);
    if (!e.ownMoney && !e.payLater) throw new DomainError("This expense was paid when it was recorded.");
    if (e.repaidOn) throw new DomainError(`It was already ${e.payLater ? "paid" : "repaid"} on ${fromDbDate(e.repaidOn)}.`);
    if (input.repaidOn > this.clock.today()) throw new DomainError("The date cannot be in the future.");
    if (input.repaidOn < fromDbDate(e.spentOn)) throw new DomainError(e.payLater ? "It cannot be paid before the day the cost is dated." : "It cannot be repaid before it was spent.");
    const accountId = await checkAccount(this.prisma.db, input.accountId, e.currency, null, await this.limits.allows("cash_book"));
    const row = await this.prisma.tx(async (tx) => {
      const updated = await tx.expense.update({
        where: { id },
        data: { repaidOn: toDbDate(input.repaidOn), repaidAccountId: accountId },
        include: expenseInclude,
      });
      await this.expenseAudit(
        tx,
        user,
        id,
        e.order,
        e.payLater
          ? `paid ${e.payee ?? e.supplier?.name ?? "the bill"} ${formatMinor(toMinor(e.amount), e.currency)} for "${e.description}"`
          : `repaid ${e.paidBy?.name ?? "the person"} ${formatMinor(toMinor(e.amount), e.currency)} for "${e.description}"`,
        "expense_repay",
        { newValues: { step: e.step, [e.payLater ? "paidOn" : "repaidOn"]: input.repaidOn, account: updated.repaidAccount?.name ?? null } },
      );
      await this.ledger.post(tx, [{ type: "expense", id }], { userId: user.id });
      return updated;
    });
    return this.expenseView(row);
  }

  /* ---------------------------------------------------------------- costs that come every month */

  /** The latest live expense of every chain that still repeats. */
  private async repeatingLatest() {
    const rows = await this.prisma.db.expense.findMany({
      where: { repeatKey: { not: null }, voidedAt: null },
      orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }],
      include: { account: { select: { id: true, name: true, archivedAt: true } } },
    });
    const latest = new Map<string, (typeof rows)[number]>();
    for (const e of rows) if (!latest.has(e.repeatKey!)) latest.set(e.repeatKey!, e);
    return [...latest.values()].filter((e) => e.repeats);
  }

  /**
   * The company's costs that come every month and are not in this month yet (money, step 4): each is proposed
   * with last month's amount, account and day; one click confirms it (a new expense of the chain), or skips it.
   */
  async repeatingCosts(user: SessionUser) {
    this.assertExpenses(user);
    const today = this.clock.today();
    const month = today.slice(0, 7);
    const lastDay = Number(monthEnd(today).slice(8));
    const latest = await this.repeatingLatest();
    return {
      month,
      /** Every cost that repeats, whether this month's is in or not (to stop one). */
      repeating: latest.length,
      waiting: latest
        .filter((e) => fromDbDate(e.spentOn).slice(0, 7) < month && e.repeatSkip !== month)
        .map((e) => {
          const day = Math.min(Number(fromDbDate(e.spentOn).slice(8, 10)), lastDay);
          return {
            key: e.repeatKey!,
            category: e.category as ExpenseCategory,
            description: e.description,
            amount: e.amount.toFixed(2),
            currency: e.currency,
            /** The day of the month it comes on, and that day this month. */
            day,
            on: `${month}-${String(day).padStart(2, "0")}`,
            account: e.account && !e.account.archivedAt ? { id: e.account.id, name: e.account.name } : null,
            last: { on: fromDbDate(e.spentOn), amount: e.amount.toFixed(2) },
          };
        })
        .sort((a, b) => a.day - b.day || a.description.localeCompare(b.description)),
    };
  }

  /** Skip this month's (it is proposed again next month), or stop the cost from repeating at all. */
  async repeatingChange(user: SessionUser, key: string, what: "skip" | "stop") {
    this.assertExpenses(user);
    const e = (await this.repeatingLatest()).find((x) => x.repeatKey === key);
    if (!e) throw new NotFoundError("Repeating cost");
    const month = this.clock.today().slice(0, 7);
    await this.prisma.tx(async (tx) => {
      await tx.expense.update({ where: { id: e.id }, data: what === "skip" ? { repeatSkip: month } : { repeats: false } });
      await this.expenseAudit(tx, user, e.id, null, what === "skip" ? `skipped "${e.description}" for ${month}` : `"${e.description}" no longer repeats`, "expense_edit");
      // No amount changes; posting again keeps the rule "every write to money goes through the ledger" (it finds nothing to change).
      await this.ledger.post(tx, [{ type: "expense", id: e.id }], { userId: user.id });
    });
    return this.repeatingCosts(user);
  }

  /**
   * What we owe outside the suppliers' goods, across the company (money, step 3, "Suppliers and bills"): every
   * bill known and not paid yet, and every expense someone paid from their own money and was not paid back.
   * Oldest first. Managers with the expenses feature.
   */
  async openBills(user: SessionUser) {
    this.assertExpenses(user);
    const rows = await this.prisma.db.expense.findMany({
      where: { voidedAt: null, repaidOn: null, OR: [{ payLater: true }, { ownMoney: true, paidById: { not: null } }], AND: [{ OR: [{ orderId: null }, { order: { status: { not: "cancelled" } } }] }] },
      orderBy: [{ spentOn: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        category: true,
        description: true,
        amount: true,
        currency: true,
        spentOn: true,
        payLater: true,
        payee: true,
        reference: true,
        source: true,
        paidBy: person,
        supplier: { select: { id: true, name: true } },
        order: { select: { id: true, refNo: true } },
      },
    });
    const today = this.clock.today();
    const totals = new Map<string, { open: Minor; count: number }>();
    for (const e of rows) {
      const t = totals.get(e.currency) ?? { open: 0, count: 0 };
      t.open += decimalToMinor(e.amount);
      t.count += 1;
      totals.set(e.currency, t);
    }
    return {
      rows: rows.map((e) => ({
        id: e.id,
        /** A bill to pay, or a person to pay back. */
        kind: e.payLater ? ("bill" as const) : ("repay" as const),
        owedTo: e.payLater ? (e.payee ?? e.supplier?.name ?? null) : (e.paidBy?.name ?? null),
        category: e.category as ExpenseCategory,
        description: e.description,
        reference: e.reference,
        order: e.order,
        amount: e.amount.toFixed(2),
        currency: e.currency,
        /** The day it is dated, and how many days it has waited. */
        on: fromDbDate(e.spentOn),
        days: Math.max(daysBetween(fromDbDate(e.spentOn), today), 0),
        fromShipment: !!e.source?.startsWith("shipment:"),
      })),
      totals: [...totals].map(([currency, t]) => ({ currency, open: fromMinor(t.open), count: t.count })).sort((a, b) => b.count - a.count),
    };
  }

  /* ---------------------------------------------------------------- receipts */

  /** A photo or PDF of the receipt or ticket; a new one replaces the old. */
  async attachReceipt(user: SessionUser, id: string, file: { originalname: string; mimetype: string; size: number; buffer: Buffer }) {
    const e = await this.findExpense(user, id);
    const ext = file.originalname.split(".").pop()?.toLowerCase() ?? "";
    if (!RECEIPT_EXTENSIONS.has(ext)) throw new DomainError("A receipt can be a photo (JPG, PNG, WEBP) or a PDF.");
    if (file.size > this.storage.maxBytes)
      throw new DomainError(`Files can be up to ${Math.round(this.storage.maxBytes / 1024 / 1024)} MB.`);
    const name = safeFileName(file.originalname);
    const key = this.storage.keyFor(`expenses/${id}/${randomUUID()}-${name}`);
    await this.storage.put(key, file.buffer, file.mimetype);
    try {
      const row = await this.prisma.tx(async (tx) => {
        await setProof(tx, { expenseId: id }, { key, name, type: file.mimetype || "application/octet-stream", size: file.size }, user.id);
        const updated = await tx.expense.findUniqueOrThrow({ where: { id }, include: expenseInclude });
        await this.expenseAudit(
          tx,
          user,
          id,
          e.order,
          `${e.files[0] ? "replaced" : "added"} the receipt of "${e.description}"`,
          "expense_receipt",
          { newValues: { step: e.step } },
        );
        return updated;
      });
      if (e.files[0]) await this.storage.delete(e.files[0].storageKey).catch(() => undefined);
      return this.expenseView(row);
    } catch (error) {
      await this.storage.delete(key).catch(() => undefined);
      throw error;
    }
  }

  async removeReceipt(user: SessionUser, id: string) {
    const e = await this.findExpense(user, id);
    const old = e.files[0];
    if (!old) return { ok: true };
    await this.prisma.tx(async (tx) => {
      await removeProof(tx, { expenseId: id });
      await this.expenseAudit(tx, user, id, e.order, `removed the receipt of "${e.description}"`, "expense_receipt", { newValues: { step: e.step } });
    });
    await this.storage.delete(old.storageKey).catch(() => undefined);
    return { ok: true };
  }
}
