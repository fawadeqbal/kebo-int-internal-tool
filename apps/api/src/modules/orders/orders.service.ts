import { Injectable } from "@nestjs/common";
import { decimalToMinor, fromDbDate, fromDbDateOrNull, livePart, nextCount, nextReference, toDbDate, toDbDateOrNull, type Prisma, isCustomer } from "@kebo/database";
import { formatMinor, fxRate, toMinor } from "@kebo/money";
import {
  can,
  checkMove,
  balanceWhenOf,
  buyerChanges,
  type BuyerSnapshot,
  customerLetters,
  orderReadyOn,
  routeFromTerms,
  routePlan,
  isLeadFrom,
  isWarrantyFrom,
  leadWords,
  type AgreedTermsInput,
  partsPlan,
  plainQuoteParts,
  quotePartsOf,
  nextStage,
  ORDER_STAGE_LABEL,
  proformaNumber,
  STAGE_FLOW,
  type MoveStageInput,
  type OrderDetailsInput,
  type PaymentRoute,
} from "@kebo/shared";
import { addDays, DomainError, ForbiddenError, GateError, NotFoundError, type ISODate } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { orderAccess } from "../../common/auth/order-access";
import { SettingsService } from "../settings/settings.service";
import { EventBus, type DomainEvent } from "../../common/events/event-bus";
import { StagesService } from "../inquiries/stages.service";
import { requireReason } from "../../common/audit/reason";
import { supplierBorneExpenses, supplierPositionOf, fxOf, reachedOn, supplierPaidRelation } from "../billing/api";
import { LimitsService } from "../../common/company/limits.service";
import { createPlan } from "../billing/api";
import { buyerAtOrder, buyerNow, buyerOf } from "./buyer";
import { setPaymentTerms } from "./payment-terms";
import { freezeOrderDoc, packingFinalNow } from "./order-docs";
import { LedgerPosting } from "../ledger/posting.service";
import { onPrimaryShipment, shipFacts } from "./shipment-facts";
import { readyWords, setReadyAll, setReadyDates } from "./ready";
import { readyOnOf } from "@kebo/database";
import { orderInclude, type OrderRow, goodsOf } from "./order-rows";
import { AGREED_CHANGED, agreedSnapshot, depositInOn, agreedView } from "./agreed-terms";
import { OrderViewService } from "./order-view.service";

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly events: EventBus,
    private readonly stages: StagesService,
    private readonly limits: LimitsService,
    private readonly ledger: LedgerPosting,
    private readonly views: OrderViewService,
  ) {}

  /** A payment recorded: an order whose lead time counts from the deposit gets its ship-by date once the deposit is in. */
  onModuleInit() {
    this.events.on("payment.recorded", (e) => this.shipByFromDeposit(e.orderId));
  }

  /**
   * Ship by, worked out (design "terms that travel"): the lead time agreed counted from the day the deposit was in
   * (paid in full), unless someone typed the date by hand. Moves with the payments (a voided one moves it back);
   * nothing happens while the deposit is not in.
   */
  async shipByFromDeposit(orderId: string) {
    await this.prisma.tx(async (tx) => {
      const o = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          refNo: true,
          status: true,
          leadDays: true,
          leadFrom: true,
          shipBy: true,
          shipByTyped: true,
          receivables: { where: { part: "deposit" }, select: { amount: true } },
          allocations: { where: livePart, orderBy: [{ on: "asc" }, { createdAt: "asc" }], select: { amount: true, bankCharges: true, on: true } },
        },
      });
      if (!o || o.status === "cancelled" || o.leadDays === null || o.leadFrom !== "after_payment" || o.shipByTyped) return;
      const depositMinor = o.receivables.reduce((t, r) => t + decimalToMinor(r.amount), 0);
      const inOn = depositMinor > 0 ? reachedOn(o.allocations, depositMinor) : null;
      const shipBy = inOn ? addDays(inOn, o.leadDays) : null;
      if (!shipBy || fromDbDateOrNull(o.shipBy) === shipBy) return;
      await tx.order.update({ where: { id: orderId }, data: { shipBy: toDbDate(shipBy) } });
      await this.audit.record(tx, {
        userId: null,
        action: "update",
        entityType: "order",
        entityId: orderId,
        summary: `${o.refNo}: ship by ${shipBy}, ${o.leadDays} days after the deposit came in (${inOn})`,
        oldValues: { shipBy: fromDbDateOrNull(o.shipBy) },
        newValues: { shipBy },
      });
    });
  }

  /* ---------------------------------------------------------------- creating and cancelling */

  /** The order made when a revision is accepted (inside that transaction): the accepted lines frozen and the terms copied. */
  async createFromRevision(
    tx: Tx,
    revisionId: string,
    optionId: string,
    acceptedOn: ISODate,
    actorId: string,
    accept: { customerRef?: string | null; route?: PaymentRoute } = {},
  ) {
    const rev = await tx.quotationRevision.findUniqueOrThrow({
      where: { id: revisionId },
      include: { quotation: { include: { inquiry: true } } },
    });
    // The order is the accepted option: its lines, its total.
    // With the supplier price each line was bought at (frozen on the order: what we owe the supplier),
    // and the costs to reach the basis it was sold on (part of its cost).
    const option = await tx.quotationOption.findFirstOrThrow({
      where: { id: optionId, revisionId },
      include: {
        lines: {
          orderBy: { sortOrder: "asc" },
          include: {
            supplierQuoteLine: {
              select: { unitPrice: true, taxRate: true, supplierQuote: { select: { supplierId: true, currency: true, taxIncluded: true } } },
            },
          },
        },
        costs: true,
      },
    });
    const inquiry = rev.quotation.inquiry;
    const refNo = await nextReference(tx, "order", Number(this.clock.today().slice(0, 4)));
    // The order's rate to the main currency today, kept so its revenue never moves with later rates.
    const { sales } = await this.settings.get();
    const mainRate = fxRate(rev.currency, sales.currency, sales.currency, sales.exchangeRates);
    // The buyer every paper of the order prints: the quotation's customer, details missing there from the customer now.
    const buyer = await buyerAtOrder(tx, { customerId: inquiry.customerId, contactId: inquiry.contactId, sent: rev.customerSnapshot }, this.clock.today());
    const order = await tx.order.create({
      data: {
        refNo,
        inquiryId: inquiry.id,
        revisionId: rev.id,
        customerId: inquiry.customerId,
        orderedOn: toDbDate(acceptedOn),
        customerRef: accept.customerRef?.trim() || null,
        stage: "confirmed",
        currency: rev.currency,
        total: option.total,
        depositPercent: rev.depositPercent,
        balanceTerms: rev.balanceTerms,
        incoterm: rev.incoterm,
        incotermPlace: rev.incotermPlace,
        // Agreed with the customer (design "terms that travel"): the quotation's terms copied, so the order keeps
        // them while the quotation stays as it was sent. Ship by: worked out from the lead time when it counts from
        // the order (after the deposit: once the deposit is in, see OrderTermsEvents).
        termsCopied: true,
        portOfDischarge: rev.portOfDischarge,
        leadDays: option.leadDays,
        leadFrom: option.leadDays === null ? null : isLeadFrom(option.leadFrom) ? option.leadFrom : "after_payment",
        shipBy: option.leadDays !== null && option.leadFrom === "after_order" ? toDbDate(addDays(acceptedOn, option.leadDays)) : null,
        warrantyMonths: rev.warrantyMonths,
        warrantyFrom: rev.warrantyMonths === null ? null : isWarrantyFrom(rev.warrantyFrom) ? rev.warrantyFrom : "shipment",
        warrantyWords: rev.warranty,
        deliveryConditions: rev.deliveryTerms,
        paymentConditions: rev.paymentTerms,
        conditionsNotes: rev.notes,
        mainCurrency: sales.currency,
        mainRate,
        buyerSnapshot: buyer as unknown as Prisma.InputJsonValue,
        createdById: actorId,
        costs: {
          create: option.costs
            .filter((c) => Number(c.cost) > 0)
            .map((c) => ({ step: c.step, amount: c.amount, currency: c.currency, cost: c.cost, fxRate: c.fxRate, note: c.note })),
        },
        lines: {
          create: option.lines.map((l) => ({
            quoteLineId: l.id,
            type: l.type,
            description: l.description,
            model: l.model,
            quantity: l.quantity,
            unit: l.unit,
            unitPrice: l.unitPrice,
            lineTotal: l.lineTotal,
            unitCost: l.unitCost,
            sortOrder: l.sortOrder,
            supplierId: l.supplierQuoteLine?.supplierQuote.supplierId ?? null,
            supplierUnitPrice: l.supplierQuoteLine?.unitPrice ?? null,
            supplierTaxRate: l.supplierQuoteLine?.taxRate ?? null,
            supplierTaxIncluded: l.supplierQuoteLine?.supplierQuote.taxIncluded ?? false,
            supplierCurrency: l.supplierQuoteLine?.supplierQuote.currency ?? null,
          })),
        },
        stageChanges: {
          create: { toStage: "confirmed", byId: actorId, note: `${rev.quotation.refNo} R${rev.number} Option ${option.letter} accepted` },
        },
      },
    });
    // The order starts on the route the accepted terms imply (an LC for "letter of credit", informal with that
    // balance timing), shown "from the quotation" and changeable (choosing another rebuilds what is not paid or
    // changed by hand). The plan is built from it: the deposit dated, the balance with its due rule.
    const days = (await this.settings.get()).reminders;
    const terms = routeFromTerms(rev.balanceTerms);
    // Chosen when it was accepted ("Payment route"), else on the quotation ("How they pay"): another route than the terms imply.
    const chosen = accept.route ?? rev.paymentRoute ?? undefined;
    const implied: typeof terms =
      !chosen || chosen === terms.route
        ? terms
        : chosen === "informal"
          ? { route: "informal", balanceWhen: terms.balanceWhen ?? (rev.balanceTerms === "against_bl_copy" ? "against_bl_copy" : "before_shipment"), lcTerms: null, lcDays: null }
          : chosen === "letter_of_credit"
            ? { route: "letter_of_credit", balanceWhen: null, lcTerms: "at_sight", lcDays: null }
            : { route: "bank_contract", balanceWhen: null, lcTerms: null, lcDays: null };
    const route =
      implied.route && implied.route !== "informal" && !(await this.limits.allows("bank_contracts"))
        ? { route: null, balanceWhen: balanceWhenOf(rev.balanceTerms), lcTerms: null, lcDays: null }
        : implied;
    // A deposit and one balance: the route builds the plan, as it always did. More parts (30 · 60 · 10 after the
    // site test): the plan is the quotation's parts, each dated by its rule.
    const parts = quotePartsOf(rev);
    const plan = plainQuoteParts(parts)
      ? routePlan(decimalToMinor(option.total), Number(rev.depositPercent), route, acceptedOn, days.depositDays, days.balanceDays)
      : partsPlan(parts, decimalToMinor(option.total), acceptedOn, days.depositDays, days.balanceDays);
    await createPlan(tx, order.id, plan);
    // How the customer pays: its own row (order_payment_terms), made with every order.
    await setPaymentTerms(tx, order.id, { route: route.route, balanceWhen: route.balanceWhen, lcTerms: route.lcTerms, lcDays: route.lcDays });
    await this.audit.record(tx, {
      userId: actorId,
      action: "create",
      entityType: "order",
      entityId: order.id,
      summary: `Order ${refNo} from ${rev.quotation.refNo} R${rev.number} Option ${option.letter} (${formatMinor(toMinor(option.total), rev.currency)})`,
    });
    // The ledger: the customer owes the order total, and we owe each supplier its part, from today.
    await this.ledger.post(tx, [{ type: "order_all", id: order.id }], { userId: actorId });
    const event: DomainEvent = {
      type: "order.created",
      orderId: order.id,
      refNo,
      inquiryId: inquiry.id,
      actorId,
      notify: [inquiry.assigneeId, inquiry.createdById].filter((v): v is string => !!v),
    };
    return { order, event };
  }

  /**
   * Gives the proforma its number, dated today: prefix (Settings), YYMMDD,
   * the customer's letters and the deal handler's count this year, e.g.
   * KEB260916TN07. Once issued the number does not change.
   */
  async issueProforma(user: SessionUser, id: string) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot issue proformas.");
    const settings = await this.settings.get();
    const { company } = settings;
    const fx = fxOf(settings, await this.limits.allows("expenses"));
    await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
      const o = await this.load(user, id, tx);
      if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
      const today = this.clock.today();
      if (o.proformaNo) {
        // Issued, with its next version open (Make again): that version is made final as it prints now.
        const latest = await tx.orderPaper.findFirst({ where: { orderId: id, kind: "proforma" }, orderBy: { version: "desc" } });
        if (latest?.status !== "draft") throw new DomainError(`The proforma is already issued as ${o.proformaNo}.`);
        await freezeOrderDoc(tx, id, "proforma", { settings, fx, today, byId: user.id });
        await this.audit.record(tx, {
          userId: user.id,
          action: "paper.final",
          entityType: "order",
          entityId: id,
          summary: `${o.refNo}: Proforma invoice ${o.proformaNo} made final (version ${latest.version})`,
          newValues: { kind: "proforma", number: o.proformaNo, version: latest.version, step: "payment" },
        });
        return;
      }
      const customer = await tx.party.findUniqueOrThrow({ where: { ...isCustomer, id: o.customerId }, select: { name: true, initials: true } });
      const letters = customer.initials || customerLetters(customer.name);
      // The count belongs to the person handling the deal (or whoever issues it when nobody does).
      const person = o.inquiry.assigneeId ?? user.id;
      const key = `pi:${person}:${today.slice(0, 4)}`;
      let number = "";
      // Two people can reach the same number for the same customer on the same day: take the next count then.
      for (let tries = 0; tries < 20 && !number; tries++) {
        const candidate = proformaNumber(company.proformaPrefix, today, letters, await nextCount(tx, key));
        if (!(await tx.order.findFirst({ where: { proformaNo: candidate }, select: { id: true } }))) number = candidate;
      }
      if (!number) throw new DomainError("Could not find a free proforma number. Try again.");
      await tx.order.update({ where: { id }, data: { proformaNo: number, proformaIssuedOn: toDbDate(today) } });
      // Issued is final: exactly what it prints now is kept, and re-printing the number shows it.
      await freezeOrderDoc(tx, id, "proforma", { settings, fx, today, byId: user.id });
      await this.audit.record(tx, {
        userId: user.id,
        action: "update",
        entityType: "order",
        entityId: id,
        summary: `Issued proforma ${number} for order ${o.refNo}`,
        newValues: { proformaNo: number, proformaIssuedOn: today },
      });
    });
    return this.get(user, id);
  }

  /* ---------------------------------------------------------------- reading */

  /** An order the person may see, or 404. */
  async load(user: SessionUser, id: string, db: PrismaService["db"] | Tx = this.prisma.db): Promise<OrderRow> {
    const o = await db.order.findFirst({ where: { id, ...orderAccess(user) }, include: orderInclude });
    if (!o) throw new NotFoundError("Order");
    return o;
  }

  async get(user: SessionUser, id: string) {
    const o = await this.load(user, id);
    return { ...(await this.views.view(o, user)), supplierFiles: await this.views.supplierFilesOf(user, o.id), supplierTerms: await this.views.supplierTermsOf(user, o) };
  }

  /**
   * Changing what was agreed with the customer (design "terms that travel"): the place, the port of discharge,
   * the lead time and ship by, the warranty and the conditions (the payment is its plan's). An older order takes
   * its quotation's as its own copy first. Anything that then differs from what the quotation said asks why; the
   * quotation stays as it was sent. Ship by follows the lead time unless a date is typed.
   */
  async setAgreed(user: SessionUser, id: string, input: AgreedTermsInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
      const o = await this.load(user, id, tx);
      if (o.status !== "open") throw new DomainError("This order is not open.");
      const was = agreedView(o);
      const keep = <T>(v: T | undefined, old: T) => (v === undefined ? old : v);
      const next = {
        incotermPlace: keep(input.incotermPlace, o.incotermPlace),
        portOfDischarge: keep(input.portOfDischarge, was.portOfDischarge),
        leadDays: keep(input.leadDays, was.leadDays),
        leadFrom: keep(input.leadFrom, was.leadFrom),
        warrantyMonths: keep(input.warrantyMonths, was.warrantyMonths),
        warrantyFrom: keep(input.warrantyFrom, was.warrantyFrom),
        warrantyWords: keep(input.warranty, was.warranty),
        deliveryConditions: keep(input.deliveryConditions, was.deliveryConditions),
        paymentConditions: keep(input.paymentConditions, was.paymentConditions),
        conditionsNotes: keep(input.notes, was.notes),
      };
      const leadFrom = next.leadDays === null ? null : (next.leadFrom ?? "after_payment");
      const warrantyFrom = next.warrantyMonths === null ? null : (next.warrantyFrom ?? "shipment");
      const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) || (typeof a === "string" && typeof b === "string" && a.trim() === b.trim());
      // Ship by: a date typed (another one than it has) is kept as typed; emptied, it is worked out again.
      const shipByWas = fromDbDateOrNull(o.shipBy);
      const shipByNew = input.shipBy !== undefined && !same(input.shipBy, shipByWas);
      // Each thing changed now, and whether it now differs from what the quotation said (the place: from the order's as accepted).
      const q = was.quoted;
      const now: { what: string; fromQuote: boolean }[] = [];
      const leadNow = (days: number | null, from: string | null) => (days === null ? "none" : leadWords(days, from, "customer"));
      if (!same(next.portOfDischarge, was.portOfDischarge)) now.push({ what: `port of discharge ${next.portOfDischarge ?? "none"}`, fromQuote: !same(next.portOfDischarge, q.portOfDischarge) });
      if (!same(next.leadDays, was.leadDays) || !same(leadFrom, was.leadFrom))
        now.push({ what: `lead time ${leadNow(next.leadDays, leadFrom)}`, fromQuote: !same(next.leadDays, q.leadDays) || (next.leadDays !== null && !same(leadFrom, q.leadFrom ?? "after_payment")) });
      if (!same(next.warrantyMonths, was.warrantyMonths) || !same(warrantyFrom, was.warrantyFrom) || !same(next.warrantyWords, was.warranty))
        now.push({
          what: "warranty",
          fromQuote: !same(next.warrantyMonths, q.warrantyMonths) || (next.warrantyMonths !== null && !same(warrantyFrom, q.warrantyFrom ?? "shipment")) || !same(next.warrantyWords, q.warranty),
        });
      if (!same(next.deliveryConditions, was.deliveryConditions)) now.push({ what: "delivery conditions", fromQuote: !same(next.deliveryConditions, q.deliveryConditions) });
      if (!same(next.paymentConditions, was.paymentConditions)) now.push({ what: "payment conditions", fromQuote: !same(next.paymentConditions, q.paymentConditions) });
      if (!same(next.conditionsNotes, was.notes)) now.push({ what: "notes", fromQuote: !same(next.conditionsNotes, q.notes) });
      if (!same(next.incotermPlace, o.incotermPlace)) now.push({ what: `place ${next.incotermPlace ?? "none"}`, fromQuote: true });
      if (shipByNew && input.shipBy) now.push({ what: `ship by ${input.shipBy} typed`, fromQuote: true });
      if (shipByNew && !input.shipBy) now.push({ what: "ship by worked out again", fromQuote: false });
      if (!now.length) return;
      // Why? when a change leaves the order other than the quotation said, or a ship-by date is typed by hand.
      const differs = now.filter((c) => c.fromQuote).map((c) => c.what);
      const reason = differs.length ? requireReason(input.reason, "agreed", "what was agreed with the customer changes from the quotation") : input.reason;
      let shipBy = shipByWas;
      // An older order's ship by was typed by hand (before ship by was worked out): it stays as it is.
      let shipByTyped = o.shipByTyped || (!o.termsCopied && shipByWas !== null);
      if (shipByNew) {
        shipByTyped = input.shipBy !== null;
        shipBy = input.shipBy ?? null;
      }
      // Worked out: from the order now; from the deposit once it is in (below); emptied with nothing to count from, empty.
      if (!shipByTyped && next.leadDays !== null && leadFrom === "after_order") shipBy = addDays(fromDbDate(o.orderedOn), next.leadDays);
      else if (!shipByTyped && next.leadDays !== null && leadFrom === "after_payment") {
        const inOn = depositInOn(o);
        shipBy = inOn ? addDays(inOn, next.leadDays) : null;
      }
      else if (!shipByTyped && shipByNew) shipBy = null;
      await tx.order.update({
        where: { id },
        data: {
          termsCopied: true,
          incotermPlace: next.incotermPlace,
          portOfDischarge: next.portOfDischarge,
          leadDays: next.leadDays,
          leadFrom,
          warrantyMonths: next.warrantyMonths,
          warrantyFrom,
          warrantyWords: next.warrantyWords,
          deliveryConditions: next.deliveryConditions,
          paymentConditions: next.paymentConditions,
          conditionsNotes: next.conditionsNotes,
          shipBy: toDbDateOrNull(shipBy),
          shipByTyped,
        },
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: "update",
        entityType: "order",
        entityId: id,
        summary: `${o.refNo}: ${AGREED_CHANGED} (${now.map((c) => c.what).join(", ")})`,
        // The same keys before and after, in words where a value is a choice (the history lists what changed).
        oldValues: agreedSnapshot({ ...was, incotermPlace: o.incotermPlace, shipBy: shipByWas }),
        newValues: agreedSnapshot({
          ...next,
          warranty: next.warrantyWords,
          notes: next.conditionsNotes,
          leadFrom,
          warrantyFrom,
          shipBy,
        }),
        reason,
      });
    });
    // The deposit may already be in: a lead time from the deposit dates ship by now.
    await this.shipByFromDeposit(id);
    return this.get(user, id);
  }

  /** What we still owe on an order, in words: each supplier's balance and each bill not paid yet. */
  private async weOwe(tx: Tx, orderId: string): Promise<string[]> {
    const fx = fxOf(await this.settings.get(), await this.limits.allows("expenses"));
    const o = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        lines: { select: { supplierId: true, supplierUnitPrice: true, supplierCurrency: true, supplierTaxRate: true, supplierTaxIncluded: true, quantity: true, supplier: { select: { name: true } } } },
        supplierPaid: supplierPaidRelation,
        expenses: supplierBorneExpenses,
      },
    });
    const bills = await tx.expense.findMany({ where: { orderId, voidedAt: null, payLater: true, repaidOn: null }, select: { amount: true, currency: true, description: true } });
    const name = (id: string) => o.lines.find((l) => l.supplierId === id)?.supplier?.name ?? "a supplier";
    return [
      ...supplierPositionOf(o, fx)
        .filter((r) => r.toPayMinor > 0)
        .map((r) => `${formatMinor(r.toPayMinor, r.currency)} to ${name(r.supplierId)}`),
      ...bills.map((b) => `${formatMinor(toMinor(b.amount.toString()), b.currency)} for ${b.description}`),
    ];
  }

  /**
   * One stage forward or back. A forward move with warnings (no deposit, money
   * due) is refused with code "confirm" and the warnings, until it is sent again
   * with confirm: true. Moving to Shipped records the ship date and B/L; Done
   * closes the order; moving back from Done reopens it.
   */
  async moveStage(user: SessionUser, id: string, input: MoveStageInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    const today = this.clock.today();
    if (input.shippedOn && input.shippedOn > today) throw new DomainError("The ship date cannot be in the future.");
    const event = await this.prisma.tx(async (tx) => {
      // Lock the order first: two people pressing the button at once are served one after the other.
      await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
      const o = await this.load(user, id, tx);
      const m = this.views.moneyOf(o, fxOf(await this.settings.get(), await this.limits.allows("expenses")));
      const check = checkMove(o.stage, input.to, o.status, { ...m, goods: goodsOf(o.lines, o.packedAt), weOwe: input.to === "done" ? await this.weOwe(tx, o.id) : [] });
      if (!check.ok) throw new GateError(check.message, check.code);
      if (check.warnings.some((w) => w.code === "money_due") && !can(user, "orders.manage")) {
        throw new GateError(
          `${check.warnings.find((w) => w.code === "money_due")!.message} Record the payment first, or ask a manager to close it.`,
          "manager_needed",
        );
      }
      if (check.warnings.length && !input.confirm) throw new GateError(check.warnings.map((w) => w.message).join(" "), "confirm");
      const forward = input.to === nextStage(o.stage);
      const given = input.reason?.trim() || input.note;
      const reason = !forward
        ? requireReason(given, "orderBack", "the order moves back")
        : input.to === "done" && check.warnings.some((w) => w.code === "money_due")
          ? requireReason(given, "closeWithDue", "the order closes with money still due")
          : given;
      const data: Prisma.OrderUpdateInput = { stage: input.to, stageSince: new Date() };
      if (input.to === "shipped" && forward) {
        // The ship date and B/L are the shipment's (Shipment 1, made when there is none). Shipped again after
        // a move back: the real ship date is kept unless a new one is given.
        const was = shipFacts(o.shipments).shippedOn;
        if (input.shippedOn || !was || input.blNo)
          await onPrimaryShipment(tx, o, {
            ...(input.shippedOn || !was ? { departedOn: input.shippedOn ?? today } : {}),
            ...(input.blNo ? { blNo: input.blNo } : {}),
          });
      }
      if (input.to === "done") Object.assign(data, { status: "closed", closedAt: new Date() });
      if (o.stage === "done" && !forward) Object.assign(data, { status: "open", closedAt: null });
      await tx.order.update({ where: { id: o.id }, data });
      // The goods' ready date (every supplier's): the customer's and the suppliers' plans follow it by themselves.
      if (input.to === "in_production" && input.readyOn) await setReadyAll(tx, o.id, input.readyOn);
      if (input.to === "shipped" && forward) await this.freezePacking(tx, o.id, user.id);
      await tx.orderStageChange.create({
        data: {
          orderId: o.id,
          fromStage: o.stage,
          toStage: input.to,
          note: input.note ?? (reason || null),
          confirmed: check.warnings.length > 0,
          byId: user.id,
        },
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: "stage_change",
        entityType: "order",
        entityId: o.id,
        summary: `${o.refNo}: ${ORDER_STAGE_LABEL[o.stage]} → ${ORDER_STAGE_LABEL[input.to]}${check.warnings.length ? ` (went ahead: ${check.warnings.map((w) => w.message).join(" ")})` : ""}${input.note ? ` — ${input.note}` : ""}`,
        oldValues: { stage: o.stage },
        newValues: { stage: input.to },
        reason,
      });
      return {
        type: "order.stageChanged",
        orderId: o.id,
        refNo: o.refNo,
        from: o.stage,
        to: input.to,
        actorId: user.id,
        notify: [o.inquiry.assigneeId].filter((v): v is string => !!v),
      } satisfies DomainEvent;
    });
    await this.events.publish(event);
    return this.get(user, id);
  }

  /**
   * The order flow moved on (ordered from the supplier, a shipment left): the
   * order's stage follows by itself, forward only and only while it is open.
   * No warnings are asked (the work already happened); the history says why.
   * Nothing is copied: the ship date and B/L stay on the shipment.
   * Runs inside the caller's transaction; publish the returned event after it.
   */
  async followFlow(tx: Tx, user: SessionUser, orderId: string, to: "in_production" | "shipped", why: string) {
    const o = await this.load(user, orderId, tx);
    if (o.status !== "open" || STAGE_FLOW.indexOf(o.stage) >= STAGE_FLOW.indexOf(to)) return null;
    const data: Prisma.OrderUpdateInput = { stage: to, stageSince: new Date() };
    await tx.order.update({ where: { id: o.id }, data });
    if (to === "shipped") await this.freezePacking(tx, o.id, user.id);
    await tx.orderStageChange.create({
      data: { orderId: o.id, fromStage: o.stage, toStage: to, note: why, confirmed: false, byId: user.id },
    });
    await this.audit.record(tx, {
      userId: user.id,
      action: "stage_change",
      entityType: "order",
      entityId: o.id,
      summary: `${o.refNo}: ${ORDER_STAGE_LABEL[o.stage]} → ${ORDER_STAGE_LABEL[to]} by itself (${why})`,
      oldValues: { stage: o.stage },
      newValues: { stage: to },
    });
    return {
      type: "order.stageChanged",
      orderId: o.id,
      refNo: o.refNo,
      from: o.stage,
      to,
      actorId: user.id,
      notify: [o.inquiry.assigneeId].filter((v): v is string => !!v),
    } satisfies DomainEvent;
  }

  /** Publish what followFlow returned, once its transaction is committed. */
  async announce(event: DomainEvent | null) {
    if (event) await this.events.publish(event);
  }

  /**
   * The packing list is final once the order is shipped and its packing filled in (whichever comes last):
   * what it prints then is kept. A later change needs "Make again" (version 2).
   */
  async freezePacking(tx: Tx, orderId: string, byId: string) {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { stage: true, packedAt: true } });
    if (!packingFinalNow(o) || (await tx.orderPaper.findFirst({ where: { orderId, kind: "packing-list" }, select: { id: true } }))) return;
    const settings = await this.settings.get();
    await freezeOrderDoc(tx, orderId, "packing-list", {
      settings,
      fx: fxOf(settings, await this.limits.allows("expenses")),
      today: this.clock.today(),
      byId,
    });
  }

  /**
   * POST /orders/:id/buyer — "Refresh from customer": the buyer on the order's papers taken again from the
   * customer as it is now, and why (in the history, with what changed). Only papers made from now on print
   * it: final papers, the issued proforma included, keep the buyer they were printed with.
   */
  async refreshBuyer(user: SessionUser, id: string, reason: string) {
    if (!can(user, "documents.manage") && !can(user, "orders.update")) throw new ForbiddenError("You cannot change the documents of orders.");
    await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
      const o = await this.load(user, id, tx);
      if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
      const full = await tx.order.findUniqueOrThrow({
        where: { id },
        select: { buyerSnapshot: true, customerId: true, inquiry: { select: { contactId: true } }, revision: { select: { customerSnapshot: true } } },
      });
      const today = this.clock.today();
      const was = await buyerOf(tx, full, today);
      const now = await buyerNow(tx, full.customerId, full.inquiry.contactId, today);
      const changed = buyerChanges(was, now);
      await tx.order.update({ where: { id }, data: { buyerSnapshot: now as unknown as Prisma.InputJsonValue } });
      await this.audit.record(tx, {
        userId: user.id,
        action: "order.buyer",
        entityType: "order",
        entityId: id,
        summary: `${o.refNo}: buyer on the documents refreshed from the customer (${changed.length ? changed.join(", ") : "nothing changed"}) — ${reason}`,
        oldValues: { buyer: was },
        newValues: { buyer: now, step: "documents" },
        reason,
      });
    });
    return this.buyerView(user, id);
  }

  /** The buyer on the order's papers, and what differs from the customer now (the Make page's "Buyer as on the order"). */
  async buyerView(user: SessionUser, id: string) {
    await this.load(user, id);
    const o = await this.prisma.db.order.findUniqueOrThrow({
      where: { id },
      select: { buyerSnapshot: true, customerId: true, inquiry: { select: { contactId: true } }, revision: { select: { customerSnapshot: true } } },
    });
    const today = this.clock.today();
    const buyer: BuyerSnapshot = await buyerOf(this.prisma.db, o, today);
    const now = await buyerNow(this.prisma.db, o.customerId, o.inquiry.contactId, today);
    return { buyer, changes: buyerChanges(buyer, now) };
  }

  /** POST /orders/:id/quoted-terms — print the quotation's own payment text although the route now differs (or stop). */
  async setQuotedTerms(user: SessionUser, id: string, print: boolean) {
    if (!can(user, "documents.manage") && !can(user, "orders.update")) throw new ForbiddenError("You cannot change the documents of orders.");
    await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
      const o = await this.load(user, id, tx);
      if (o.printQuotedTerms === print) return;
      await tx.order.update({ where: { id }, data: { printQuotedTerms: print } });
      await this.audit.record(tx, {
        userId: user.id,
        action: "update",
        entityType: "order",
        entityId: id,
        summary: `${o.refNo}: the quotation's payment text ${print ? "printed on the documents too" : "left off the documents"} (the route differs from it)`,
        oldValues: { printQuotedTerms: o.printQuotedTerms },
        newValues: { printQuotedTerms: print, step: "payment" },
      });
    });
    return { print };
  }

  /* ---------------------------------------------------------------- goods */

  /**
   * Dates and details, editable at any stage. Only the fields sent change; an empty one is cleared.
   * Shipped on, the B/L and the container are Shipment 1's (made when there is none): saved there, the one
   * place the papers, the sections and the reports read them from.
   */
  async setDetails(user: SessionUser, id: string, input: OrderDetailsInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    if (input.shippedOn && input.shippedOn > this.clock.today()) throw new DomainError("The ship date cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
      const o = await this.load(user, id, tx);
      if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
      const data: Prisma.OrderUpdateInput = {};
      if (input.shipBy !== undefined) {
        data.shipBy = toDbDateOrNull(input.shipBy);
        // Typed by hand: the lead time no longer moves it; emptied: it is worked out again.
        if ((input.shipBy ?? null) !== fromDbDateOrNull(o.shipBy)) data.shipByTyped = input.shipBy !== null;
      }
      if (input.documentTitle !== undefined) data.documentTitle = input.documentTitle;
      if (input.portOfDischarge !== undefined) data.portOfDischarge = input.portOfDischarge;
      if (input.shippingMarks !== undefined) data.shippingMarks = input.shippingMarks;
      if (input.customerRef !== undefined) data.customerRef = input.customerRef;
      if (input.customerPoOn !== undefined) data.customerPoOn = toDbDateOrNull(input.customerPoOn);
      if (input.consignee !== undefined) data.consignee = input.consignee;
      if (input.notifyParty !== undefined) data.notifyParty = input.notifyParty;
      if (input.deliveryAddress !== undefined) data.deliveryAddress = input.deliveryAddress;
      const ship = shipFacts(o.shipments);
      // Once shipped, the ship date and B/L are on the customer's documents: changing them says why.
      const shippedFacts =
        (o.stage === "shipped" || o.stage === "done") &&
        ((input.shippedOn !== undefined && input.shippedOn !== ship.shippedOn && ship.shippedOn !== null) ||
          (input.blNo !== undefined && (input.blNo ?? null) !== ship.blNo && ship.blNo !== null));
      const reason = shippedFacts ? requireReason(input.reason, "shipping", "the ship date or B/L changes after shipping") : input.reason;
      const before = {
        shipBy: fromDbDateOrNull(o.shipBy),
        readyOn: readyOnOf(o),
        shippedOn: ship.shippedOn,
        blNo: ship.blNo,
        documentTitle: o.documentTitle,
        portOfDischarge: o.portOfDischarge,
        containerNo: ship.containerNo,
        shippingMarks: o.shippingMarks,
      };
      const onShipment = {
        ...(input.shippedOn !== undefined && input.shippedOn !== ship.shippedOn ? { departedOn: input.shippedOn } : {}),
        ...(input.blNo !== undefined && input.blNo !== ship.blNo ? { blNo: input.blNo } : {}),
        ...(input.containerNo !== undefined && input.containerNo !== ship.containerNo ? { containerNo: input.containerNo } : {}),
      };
      if (Object.keys(onShipment).length) await onPrimaryShipment(tx, o, onShipment);
      if (Object.keys(data).length) await tx.order.update({ where: { id: o.id }, data });
      // The ready date is each supplier's: one date for all of them, or each supplier's own.
      const ready =
        input.readyBy !== undefined
          ? await setReadyDates(tx, o.id, input.readyBy)
          : input.readyOn !== undefined
            ? await setReadyAll(tx, o.id, input.readyOn)
            : null;
      const names = new Map(o.lines.flatMap((l) => (l.supplier ? [[l.supplier.id, l.supplier.name] as const] : [])));
      const { readyBy: _readyBy, ...sent } = input;
      await this.audit.record(tx, {
        userId: user.id,
        action: "update",
        entityType: "order",
        entityId: o.id,
        summary:
          input.containerNo !== undefined || input.shippingMarks !== undefined
            ? `${o.refNo}: container and shipping marks changed`
            : ready && ready.after.length > 1
              ? `${o.refNo}: ready dates ${readyWords(ready.after, names)}`
              : `${o.refNo}: dates and B/L changed`,
        oldValues: { ...before, ...(ready && ready.before.length > 1 ? { readyBy: readyWords(ready.before, names) } : {}) },
        newValues: {
          ...sent,
          ...(ready ? { readyOn: orderReadyOn(ready.after.flatMap((r) => (r.supplierId ? [r.supplierId] : [])), ready.after) } : {}),
          ...(ready && ready.after.length > 1 ? { readyBy: readyWords(ready.after, names) } : {}),
          reason: undefined,
        },
        reason,
      });
    });
    return this.get(user, id);
  }
}
