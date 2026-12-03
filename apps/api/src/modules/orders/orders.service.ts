import { Injectable } from "@nestjs/common";
import { decimalToMinor, fromDbDate, fromDbDateOrNull, livePart, nextCount, nextReference, toDbDate, toDbDateOrNull, type Prisma, isCustomer } from "@kebo/database";
import { documentTotals, formatMinor, fromMinor, fxRate, toMinor } from "@kebo/money";
import {
  can,
  checkMove,
  balanceTermsOf,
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
  offerTermsOf,
  warrantyLine,
  type AgreedTermsInput,
  partsPlan,
  plainQuoteParts,
  quotePartsOf,
  nextStage,
  numberQuoteLines,
  orderNeeds,
  ORDER_STAGE_HINT,
  ORDER_STAGE_LABEL,
  previousStage,
  proformaNumber,
  STAGE_BUTTON,
  STAGE_FLOW,
  type MoveStageInput,
  type OrderDetailsInput,
  type OrderFacts,
  type OrderGoods,
  type OrderLineInput,
  ORDER_STAGES,
  type OrderStage,
  type PackingInput,
  type LineCasesInput,
  caseTotals,
  type ReceiptInput,
  type LineCondition,
  LINE_CONDITION_LABEL,
  type PaymentRoute,
  orderWord,
  orderWordColumn,
  routeAsAccepted,
  hsDigits,
} from "@kebo/shared";
import { rememberZh } from "../translations/translations.service";
import { addDays, dateIn, DomainError, ForbiddenError, GateError, NotFoundError, type ISODate } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { orderAccess } from "../../common/auth/order-access";
import { caseRowOf, caseRowsSelect, caseView, rowsFromTotals, setLineCases, settlePackages } from "./line-cases";
import { SettingsService } from "../settings/settings.service";
import { EventBus, type DomainEvent } from "../../common/events/event-bus";
import { StagesService } from "../inquiries/stages.service";
import { requireReason } from "../../common/audit/reason";
import { ordersWithMoneyDue } from "../billing/api";
import { chargedExpenses, supplierBorneExpenses, supplierPositionOf, fxOf, moneyFacts, positionOf, reachedOn, supplierPaidRelation, type MoneyCtx } from "../billing/api";
import { LimitsService } from "../../common/company/limits.service";
import { chasesOf, supplierPlansFor } from "../billing/api";
import { createPlan, termsOf } from "../billing/api";
import { buyerAtOrder, buyerNow, buyerOf } from "./buyer";
import { setPaymentTerms } from "./payment-terms";
import { freezeOrderDoc, packingFinalNow, quotedTermsPrinted } from "./order-docs";
import { LedgerPosting } from "../ledger/posting.service";
import { onPrimaryShipment, orderShipments, shipFacts } from "./shipment-facts";
import { readyWords, setReadyAll, setReadyDates } from "./ready";
import { readyByOf, readyOnOf, readySelect, wordFactsOf } from "@kebo/database";

/** Staff work on the deals they handle or created; managers see every deal. */
/** Orders whose number, customer or inquiry (number, title) has the words. */
function orderSearch(term: string | undefined): Prisma.OrderWhereInput {
  const t = term?.trim();
  if (!t) return {};
  return {
    OR: [
      { refNo: { contains: t, mode: "insensitive" } },
      { customer: { name: { contains: t, mode: "insensitive" } } },
      { inquiry: { refNo: { contains: t, mode: "insensitive" } } },
      { inquiry: { title: { contains: t, mode: "insensitive" } } },
      { purchaseOrders: { some: { number: { contains: t, mode: "insensitive" } } } },
      { shipments: { some: { containerNo: { contains: t, mode: "insensitive" } } } },
    ],
  };
}

const orderInclude = {
  cancellation: true,
  paymentTerms: true,
  allocations: { where: livePart, orderBy: [{ on: "asc" }, { createdAt: "asc" }] },
  // With what pays it, what the position needs: the plan's deposit and what was charged to the customer.
  receivables: { orderBy: { sortOrder: "asc" }, select: { amount: true, part: true } },
  expenses: chargedExpenses,
  lines: {
    orderBy: { sortOrder: "asc" },
    // The supplier each line was quoted from (through the quotation line and the supplier's price).
    include: {
      quoteLine: {
        select: {
          requestedItemId: true,
          requestedItem: { select: { parentId: true } },
          supplierQuoteLineId: true,
          supplierQuoteLine: { select: { parentId: true } },
        },
      },
      // The supplier it was bought from (frozen when the order was made).
      supplier: { select: { id: true, name: true } },
      // How it is packed, case by case (the packing list's rows).
      cases: caseRowsSelect,
    },
  },
  customer: { select: { id: true, name: true, country: true } },
  inquiry: {
    select: {
      id: true,
      refNo: true,
      title: true,
      assigneeId: true,
      requiredBy: true,
      assignee: { select: { id: true, name: true } },
      contact: { select: { name: true } },
    },
  },
  // The quotation it was made from (board: "from QUO-2026-0051 R2", "Accepted 10 Nov · Option A", delivery terms).
  revision: {
    select: {
      id: true,
      number: true,
      answeredOn: true,
      deliveryTerms: true,
      // What it said, beside what the order keeps as agreed (design "terms that travel").
      paymentTerms: true,
      notes: true,
      portOfDischarge: true,
      warranty: true,
      warrantyMonths: true,
      warrantyFrom: true,
      quotation: { select: { refNo: true } },
      options: { where: { status: "accepted" }, select: { letter: true, status: true, leadTime: true, leadDays: true, leadFrom: true, discount: true } },
    },
  },
  // The shipments hold the B/L, the day the goods left and the container (Shipment 1 first).
  shipments: orderShipments,
  // The delivery: with the shipments and the supplier order day, what the order's one status word reads.
  delivery: { select: { deliveredOn: true } },
  // Each supplier's ready date (the order's is the latest of them).
  ...readySelect,
} satisfies Prisma.OrderInclude;

type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

/** "1", "2", "2.1" for an order's lines (a supplier's parts under their line). */
export function orderLineNumbers(
  lines: {
    id: string;
    quoteLine: {
      requestedItemId: string | null;
      requestedItem: { parentId: string | null } | null;
      supplierQuoteLineId: string | null;
      supplierQuoteLine: { parentId: string | null } | null;
    } | null;
  }[],
) {
  return numberQuoteLines(
    lines.map((l) => ({
      id: l.id,
      supplierQuoteLineId: l.quoteLine?.supplierQuoteLineId ?? null,
      supplierParentId: l.quoteLine?.supplierQuoteLine?.parentId ?? null,
      requestedItemId: l.quoteLine?.requestedItemId ?? null,
      itemParentId: l.quoteLine?.requestedItem?.parentId ?? null,
    })),
  );
}

const qty = (d: { toString(): string }) => Number(d.toString());
const trimQty = (d: { toString(): string }) => String(qty(d));

/** What came in from the supplier and whether the packing list is made, for the rules in @kebo/shared. */
export function goodsOf(
  lines: { type: string; description: string; quantity: { toString(): string }; receivedQty: { toString(): string }; unit: string }[],
  packedAt: Date | null,
): OrderGoods {
  const goods = lines.filter((l) => l.type === "goods");
  const short = goods.filter((l) => qty(l.receivedQty) < qty(l.quantity));
  return {
    short: short.map((l) => `${l.description.split("\n")[0]!.slice(0, 60)}: ${trimQty(l.receivedQty)} of ${trimQty(l.quantity)} ${l.unit}`),
    lines: goods.length,
    received: goods.length - short.length,
    packed: packedAt !== null,
  };
}

type LineRow = OrderRow["lines"][number];

/** What a line shows besides the order's own columns: what reached the customer (Delivery & SAT on), the supplier's price (people who see supplier prices). */
interface LineShows {
  delivered: boolean;
  supplierPrices: boolean;
}

/** A line of the order as the screens get it: the order's columns, then what each step adds (received, packing, delivered, the supplier's price). */
function lineView(l: LineRow, no: string, show: LineShows) {
  return {
    id: l.id,
    no,
    type: l.type,
    description: l.description,
    model: l.model,
    quantity: trimQty(l.quantity),
    unit: l.unit,
    unitPrice: l.unitPrice.toFixed(2),
    lineTotal: l.lineTotal.toFixed(2),
    supplier: l.supplier ?? null,
    /** The papers' customs side: the customer's and China's HS codes, the item in Chinese and who wrote it. */
    customs: { hsCode: l.hsCode, hsCodeCn: l.hsCodeCn, descriptionZh: l.descriptionZh, zhBy: (l.zhBy as "machine" | "staff" | null) ?? null },
    receivedQty: trimQty(l.receivedQty),
    receivedOn: fromDbDateOrNull(l.receivedOn),
    packing: {
      packages: l.packages,
      packageType: l.packageType,
      netWeightKg: l.netWeightKg?.toFixed(2) ?? null,
      grossWeightKg: l.grossWeightKg?.toFixed(2) ?? null,
      cbm: l.cbm?.toFixed(3) ?? null,
      /** Case by case: what the totals above add up. */
      cases: l.cases.map(caseView),
    },
    delivered: show.delivered
      ? { qty: trimQty(l.deliveredQty), condition: (l.deliveredCondition as LineCondition | null) ?? null, note: l.deliveryNote }
      : null,
    supplierPrice:
      show.supplierPrices && l.supplierUnitPrice !== null
        ? {
            unitPrice: l.supplierUnitPrice.toFixed(2),
            taxRate: l.supplierTaxRate?.toString() ?? "0",
            /** The price already has the tax in it (not added again). */
            taxIncluded: l.supplierTaxIncluded,
            currency: l.supplierCurrency,
          }
        : null,
  };
}

/** The goods side of the order: what came in, whether it is packed, the container (Shipment 1's) and the packing totals. */
function goodsSummary(o: Pick<OrderRow, "lines" | "packedAt" | "shipments" | "shippingMarks">) {
  const g = goodsOf(o.lines, o.packedAt);
  const goodsLines = o.lines.filter((l) => l.type === "goods");
  const sum = (f: (l: (typeof goodsLines)[number]) => number) => goodsLines.reduce((t, l) => t + f(l), 0);
  return {
    lines: g.lines,
    received: g.received,
    /** Lines with something in but not all of it (review 24 Nov: one line part in read "Not received yet"). */
    started: goodsLines.filter((l) => Number(l.receivedQty ?? 0) > 0 && Number(l.receivedQty ?? 0) < Number(l.quantity)).length,
    allReceived: g.lines > 0 && g.received === g.lines,
    short: g.short,
    packed: g.packed,
    packedAt: o.packedAt,
    /** Shipment 1's container (edited on the shipment; read-only on the packing form). */
    containerNo: shipFacts(o.shipments).containerNo,
    /** Its type as booked ("1 × 20GP"), until the number is known. */
    containerType: shipFacts(o.shipments).containerType,
    shippingMarks: o.shippingMarks,
    totals: {
      packages: sum((l) => l.packages ?? 0),
      netWeightKg: sum((l) => Number(l.netWeightKg ?? 0)).toFixed(2),
      grossWeightKg: sum((l) => Number(l.grossWeightKg ?? 0)).toFixed(2),
      cbm: sum((l) => Number(l.cbm ?? 0)).toFixed(3),
    },
  };
}

/**
 * An order is Confirmed → In production → Shipped → Done, moved one button at
 * a time. Nothing blocks a move: a warning (no deposit yet, money still due)
 * asks the person to confirm, and every move is kept in the order's history.
 */
/** What was agreed with the customer as an order keeps it (and its quotation's, to tell a change from it). */
type AgreedOrder = {
  termsCopied: boolean;
  orderedOn: Date;
  portOfDischarge: string | null;
  leadDays: number | null;
  leadFrom: string | null;
  shipByTyped: boolean;
  warrantyMonths: number | null;
  warrantyFrom: string | null;
  warrantyWords: string | null;
  deliveryConditions: string | null;
  paymentConditions: string | null;
  conditionsNotes: string | null;
  revision: {
    portOfDischarge: string | null;
    warrantyMonths: number | null;
    warrantyFrom: string | null;
    warranty: string | null;
    deliveryTerms: string | null;
    paymentTerms: string | null;
    notes: string | null;
    options: { status: string; leadTime: string | null; leadDays?: number | null; leadFrom?: string | null }[];
  };
};

/** The words an order's history says when what was agreed with the customer changes (and counts them by). */
export const AGREED_CHANGED = "what was agreed with the customer changed";

/** What was agreed, as the history keeps it: one key per field, choices in words. */
function agreedSnapshot(a: {
  incotermPlace: string | null;
  portOfDischarge: string | null;
  leadDays: number | null;
  leadFrom: string | null;
  warrantyMonths: number | null;
  warrantyFrom: string | null;
  warranty: string | null;
  deliveryConditions: string | null;
  paymentConditions: string | null;
  notes: string | null;
  shipBy: string | null;
}) {
  return {
    incotermPlace: a.incotermPlace,
    portOfDischarge: a.portOfDischarge,
    leadTime: a.leadDays === null ? null : leadWords(a.leadDays, a.leadFrom, "customer"),
    warranty: warrantyLine({ warrantyMonths: a.warrantyMonths, warrantyFrom: isWarrantyFrom(a.warrantyFrom) ? a.warrantyFrom : null, warranty: a.warranty }),
    deliveryConditions: a.deliveryConditions,
    paymentConditions: a.paymentConditions,
    notes: a.notes,
    shipBy: a.shipBy,
  };
}

/**
 * How ship by came about (design "terms that travel"): typed by hand; worked out from the day the deposit was in
 * (or waiting for it), or from the order; waiting for the drawings. Null: nothing to say (an older order, no lead time).
 */
export function shipByFromOf(o: {
  termsCopied: boolean;
  shipByTyped: boolean;
  shipBy: Date | null;
  leadDays: number | null;
  leadFrom: string | null;
  orderedOn: Date;
  receivables: { amount: Prisma.Decimal; part: string | null }[];
  allocations: { amount: Prisma.Decimal; bankCharges: Prisma.Decimal; on: Date }[];
}): { by: "typed" } | { by: "deposit"; on: ISODate | null } | { by: "order"; on: ISODate } | { by: "drawings" } | null {
  if (o.shipByTyped && o.shipBy) return { by: "typed" };
  if (!o.termsCopied || o.leadDays === null) return null;
  if (o.leadFrom === "after_order") return { by: "order", on: fromDbDate(o.orderedOn) };
  if (o.leadFrom === "after_drawings") return { by: "drawings" };
  return { by: "deposit", on: depositInOn(o) };
}

/** The day the plan's deposit was in, paid in full (null: not yet, or no deposit). */
function depositInOn(o: { receivables: { amount: Prisma.Decimal; part: string | null }[]; allocations: { amount: Prisma.Decimal; bankCharges: Prisma.Decimal; on: Date }[] }): ISODate | null {
  const depositMinor = o.receivables.filter((r) => r.part === "deposit").reduce((t, r) => t + decimalToMinor(r.amount), 0);
  return depositMinor > 0 ? reachedOn(o.allocations, depositMinor) : null;
}

/**
 * Agreed with the customer (design "terms that travel"): the order's own copy (taken when the quotation was
 * accepted, changed on the order after), else (an older order) its quotation's; and the quotation's beside it.
 */
export function agreedView(o: AgreedOrder) {
  const option = o.revision.options.find((x) => x.status === "accepted") ?? o.revision.options[0];
  const quoted = {
    portOfDischarge: o.revision.portOfDischarge,
    leadDays: option?.leadDays ?? null,
    leadFrom: isLeadFrom(option?.leadFrom) ? option!.leadFrom! : null,
    leadTime: option?.leadTime ?? null,
    warrantyMonths: o.revision.warrantyMonths,
    warrantyFrom: isWarrantyFrom(o.revision.warrantyFrom) ? o.revision.warrantyFrom : null,
    warranty: o.revision.warranty,
    deliveryConditions: o.revision.deliveryTerms,
    paymentConditions: o.revision.paymentTerms,
    notes: o.revision.notes,
  };
  const own = o.termsCopied
    ? {
        portOfDischarge: o.portOfDischarge,
        leadDays: o.leadDays,
        leadFrom: isLeadFrom(o.leadFrom) ? o.leadFrom : null,
        leadTime: o.leadDays === null ? quoted.leadTime : leadWords(o.leadDays, o.leadFrom, "customer"),
        warrantyMonths: o.warrantyMonths,
        warrantyFrom: isWarrantyFrom(o.warrantyFrom) ? o.warrantyFrom : null,
        warranty: o.warrantyWords,
        deliveryConditions: o.deliveryConditions,
        paymentConditions: o.paymentConditions,
        notes: o.conditionsNotes,
      }
    : { ...quoted, portOfDischarge: o.portOfDischarge ?? quoted.portOfDischarge };
  return {
    /** The order has its own copy (false: an order made before it was kept; shown from its quotation). */
    copied: o.termsCopied,
    ...own,
    /** The warranty as the papers print it. */
    warrantyLine: warrantyLine({ warrantyMonths: own.warrantyMonths, warrantyFrom: own.warrantyFrom, warranty: own.warranty }),
    /** Ship by was typed by hand (the lead time no longer moves it). */
    shipByTyped: o.shipByTyped,
    quoted: { ...quoted, warrantyLine: warrantyLine(quoted) },
  };
}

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

  /** Where the order stands with the customer (orderPosition: the same on every screen), in the order's currency. */
  private moneyOf(o: OrderRow, fx: MoneyCtx) {
    const position = positionOf(o, fx);
    return {
      ...moneyFacts(position),
      currency: o.currency,
      // The terms the route now means (the accepted ones until a route is chosen).
      balanceTerms: balanceTermsOf(termsOf(o), o.balanceTerms),
      position,
    };
  }

  /** `chase`: the plan's part to chase (chasesOf), so the needs say its amount and date as the Payment tab does. */
  private facts(o: OrderRow, fx: MoneyCtx, chase?: OrderFacts["chase"]): OrderFacts {
    const m = this.moneyOf(o, fx);
    return {
      chase,
      ...moneyFacts(m.position),
      currency: o.currency,
      stage: o.stage,
      status: o.status,
      stageSince: dateIn(o.stageSince, this.clock.timeZone),
      readyOn: readyOnOf(o),
      shippedOn: shipFacts(o.shipments).shippedOn,
      goods: goodsOf(o.lines, o.packedAt),
    };
  }

  /** The one button to show, or none (done or cancelled). */
  private nextOf(o: OrderRow) {
    const to = o.status === "cancelled" ? null : nextStage(o.stage);
    return to ? { to, label: STAGE_BUTTON[to], stage: ORDER_STAGE_LABEL[to], hint: ORDER_STAGE_HINT[to] } : null;
  }

  private async view(o: OrderRow, user: SessionUser) {
    const show = await this.lineShows(user);
    const settings = await this.settings.get();
    const fx = fxOf(settings, await this.limits.allows("expenses"));
    const m = this.moneyOf(o, fx);
    const p = m.position;
    const days = settings.reminders;
    const history = await this.prisma.db.orderStageChange.findMany({
      where: { orderId: o.id },
      orderBy: { at: "asc" },
      include: { by: { select: { id: true, name: true } } },
    });
    const back = o.status === "cancelled" ? null : previousStage(o.stage);
    const numbers = orderLineNumbers(o.lines);
    const ship = shipFacts(o.shipments);
    const { requiredBy, contact, ...inquiry } = o.inquiry;
    return {
      id: o.id,
      refNo: o.refNo,
      /** The customer's PO / reference (given when they accepted). */
      customerRef: o.customerRef,
      /** The inquiry's contact person. */
      // The inquiry's contact, else the one its papers write to (the customer's main contact, kept on the order),
      // so the page and the papers name the same person (review 24 Nov: "Contact —" beside "Dear Imran Ali").
      contactName:
        contact?.name ??
        ((o.buyerSnapshot as { contact?: { name?: string | null } | null } | null)?.contact?.name || null),
      /** The accepted quotation: its number and revision, the day and the option chosen, its delivery terms. */
      quotation: {
        refNo: o.revision.quotation.refNo,
        revisionId: o.revision.id,
        number: o.revision.number,
        acceptedOn: fromDbDateOrNull(o.revision.answeredOn),
        option: o.revision.options[0]?.letter ?? null,
        deliveryTerms: o.revision.deliveryTerms,
      },
      status: o.status,
      stage: o.stage,
      /** Where it stands in one word, worked out from what is stored: the same in every list and on its page. */
      word: orderWord(wordFactsOf(o), await this.limits.features()),
      stageSince: dateIn(o.stageSince, this.clock.timeZone),
      inquiry,
      customer: o.customer,
      orderedOn: fromDbDate(o.orderedOn),
      shipBy: fromDbDateOrNull(o.shipBy),
      /** When the customer wanted it (the deal's "wanted by"): the suggestion for ship-by while it is empty. */
      shipBySuggested: o.shipBy ? null : fromDbDateOrNull(requiredBy),
      /** The latest of the suppliers' ready dates (known once each has given one). */
      readyOn: readyOnOf(o),
      /** Each supplier's own ready date. */
      readyBy: readyByOf(o).map((r) => ({ ...r, name: o.lines.find((l) => l.supplier?.id === r.supplierId)?.supplier?.name ?? null })),
      /** The shipment's, never the order's: the earliest day a shipment left, and Shipment 1's B/L. */
      shippedOn: ship.shippedOn,
      blNo: ship.blNo,
      /** Shipment 1, where shipped on / B/L / container are edited (null: no shipment yet). */
      shipment: ship.primary
        ? {
            id: ship.primary.id,
            mode: ship.primary.mode,
            count: ship.list.length,
            blNo: ship.primary.blNo,
            containerNo: ship.primary.containerNo,
            departedOn: fromDbDateOrNull(ship.primary.departedOn),
          }
        : null,
      documentTitle: o.documentTitle,
      portOfDischarge: o.portOfDischarge,
      /** Agreed with the customer (design "terms that travel"): Delivery, Warranty and Conditions as the order has them. */
      agreed: {
        ...agreedView(o),
        shipByFrom: shipByFromOf(o),
        /** How many times it was changed on the order after the quotation was accepted. */
        changes: await this.prisma.db.auditLog.count({ where: { entityType: "order", entityId: o.id, summary: { contains: AGREED_CHANGED } } }),
      },
      /** How the order's papers print (Documents › How the papers print). */
      papers: {
        /** The agreed payment conditions are printed (always, while the route is the one accepted). */
        conditionsPrinted: quotedTermsPrinted(o),
        /** The route differs from the one accepted: printing them is a choice. */
        conditionsChoice: !routeAsAccepted(termsOf(o), o.balanceTerms) && !!agreedView(o).paymentConditions?.trim(),
      },
      customerPoOn: fromDbDateOrNull(o.customerPoOn),
      consignee: o.consignee,
      notifyParty: o.notifyParty,
      deliveryAddress: o.deliveryAddress,
      currency: o.currency,
      total: o.total.toFixed(2),
      /** The lines before the discount and the accepted option's discount, as the proforma prints them ("0.00": none). */
      ...((t) => ({ subtotal: fromMinor(t.subtotal), discount: fromMinor(t.discount) }))(
        documentTotals(o.lines.map((l) => ({ quantity: l.quantity.toString(), unitPrice: l.unitPrice.toString() })), o.revision.options[0]?.discount.toFixed(2) ?? "0"),
      ),
      /** The deposit % as accepted on the quotation (the plan may ask for another: money.depositPercent). */
      depositPercent: Number(o.depositPercent),
      balanceTerms: o.balanceTerms,
      incoterm: o.incoterm,
      incotermPlace: o.incotermPlace,
      money: {
        total: fromMinor(p.totalMinor),
        /** Expenses charged to the customer: part of what is due ("incl. USD 800 charged"). */
        charged: fromMinor(p.chargedMinor),
        /** The deposit asked for: the plan's deposit row (else the accepted %), and that as a %. */
        deposit: fromMinor(p.depositMinor),
        depositPercent: p.depositPercent,
        received: fromMinor(p.settledMinor),
        bankCharges: fromMinor(p.bankChargesMinor),
        due: fromMinor(p.dueMinor),
        depositDue: fromMinor(p.depositOutstandingMinor),
        status: p.status,
      },
      lines: o.lines.map((l, i) => lineView(l, numbers[i]!, show)),
      goods: goodsSummary(o),
      next: this.nextOf(o),
      back: back ? { to: back, label: `Back to ${ORDER_STAGE_LABEL[back]}` } : null,
      needs: orderNeeds(
        this.facts(o, fx, (await chasesOf(this.prisma.db, [{ id: o.id, settledMinor: p.settledMinor }], this.clock.today())).get(o.id)),
        this.clock.today(),
        days,
      ),
      history: history.map((h) => ({
        id: h.id,
        from: h.fromStage,
        to: h.toStage,
        note: h.note,
        confirmed: h.confirmed,
        by: h.by,
        at: h.at,
      })),
      cancelled:
        o.status === "cancelled"
          ? {
              at: o.cancellation?.cancelledAt ?? null,
              reason: o.cancellation?.reason ?? null,
              customerMoney: o.cancellation?.customerMoney ?? null,
              supplierMoney: o.cancellation?.supplierMoney ?? null,
            }
          : null,
      documents: this.documentsOf(o),
      /** null until issued (the proforma is a draft without a number until then). */
      proforma: o.proformaNo ? { number: o.proformaNo, issuedOn: fromDbDateOrNull(o.proformaIssuedOn) } : null,
    };
  }

  /** The documents of an order, always available to print or download. */
  private documentsOf(o: OrderRow) {
    const docs = [
      { kind: "proforma", label: "Proforma invoice" },
      { kind: "packing-list", label: "Packing list" },
    ];
    return [{ kind: "quotation", label: "Quotation (accepted)", revisionId: o.revisionId }, ...docs];
  }

  async get(user: SessionUser, id: string) {
    const o = await this.load(user, id);
    return { ...(await this.view(o, user)), supplierFiles: await this.supplierFilesOf(user, o.id), supplierTerms: await this.supplierTermsOf(user, o) };
  }

  /**
   * What each supplier of the order gives (its offer's terms), beside what we agreed with the customer (design
   * "terms that travel": the customer and the supplier, side by side): its delivery basis, lead time, payment
   * parts and warranty, what its goods cost us in the order's currency, and its ready date. People who see
   * supplier prices only.
   */
  private async supplierTermsOf(user: SessionUser, o: OrderRow) {
    if (!can(user, "sourcing.manage")) return [];
    const quotes = await this.prisma.db.supplierQuote.findMany({
      where: { lines: { some: { quoteLines: { some: { orderLines: { some: { orderId: o.id } } } } } } },
      select: {
        id: true,
        reference: true,
        receivedOn: true,
        supplierId: true,
        supplier: { select: { id: true, name: true } },
        basis: true,
        basisPlace: true,
        leadTime: true,
        leadDays: true,
        leadFrom: true,
        paymentParts: true,
        advancePercent: true,
        warranty: true,
        warrantyMonths: true,
        warrantyFrom: true,
      },
    });
    const { sales } = await this.settings.get();
    const ready = readyByOf(o);
    // Agreed with each supplier: its purchase order's own copy once sent (design "terms that travel", step 3b).
    const pos = await this.prisma.db.purchaseOrder.findMany({
      where: { orderId: o.id, termsCopied: true },
      select: { supplierId: true, basis: true, basisPlace: true, leadDays: true, leadFrom: true, warrantyMonths: true, warrantyFrom: true },
    });
    return quotes.map((q) => {
      const po = pos.find((p) => p.supplierId === q.supplierId);
      const terms = offerTermsOf(q, sales.supplierAdvancePercent);
      return {
        supplier: q.supplier,
        offer: { id: q.id, reference: q.reference, receivedOn: fromDbDate(q.receivedOn) },
        basis: po ? po.basis : q.basis,
        basisPlace: po ? po.basisPlace : q.basisPlace,
        terms: po
          ? {
              ...terms,
              leadDays: po.leadDays,
              leadFrom: isLeadFrom(po.leadFrom) ? po.leadFrom : null,
              warrantyMonths: po.warrantyMonths,
              warrantyFrom: isWarrantyFrom(po.warrantyFrom) ? po.warrantyFrom : null,
            }
          : terms,
        /** Its goods' cost on the order, in the order's currency (what we pay it, at the rate quoted). */
        costMinor: o.lines
          .filter((l) => l.type === "goods" && l.supplierId === q.supplierId && l.unitCost !== null)
          .reduce((t, l) => t + Math.round(decimalToMinor(l.unitCost!) * Number(l.quantity)), 0),
        readyOn: ready.find((r) => r.supplierId === q.supplierId)?.readyOn ?? null,
      };
    });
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

  /**
   * The supplier's own quotation, catalogue and screenshots kept with the offer
   * this order was made from (evidence for what was bought), for people who
   * see supplier prices. The deal's URS and documents are the deal's files.
   */
  private async supplierFilesOf(user: SessionUser, orderId: string) {
    if (!can(user, "sourcing.manage")) return [];
    const quotes = await this.prisma.db.supplierQuote.findMany({
      where: { lines: { some: { quoteLines: { some: { orderLines: { some: { orderId } } } } } } },
      select: { id: true, supplier: { select: { name: true } } },
    });
    if (!quotes.length) return [];
    const files = await this.prisma.db.attachment.findMany({
      where: { supplierQuoteId: { in: quotes.map((q) => q.id) }, deletedAt: null, replacedById: null },
      orderBy: { createdAt: "asc" },
    });
    return files.map((f) => ({
      id: f.id,
      fileName: f.fileName,
      mimeType: f.mimeType,
      size: f.size,
      kind: f.kind,
      note: f.note,
      uploadedOn: f.createdAt.toISOString(),
      supplier: quotes.find((q) => q.id === f.supplierQuoteId)!.supplier.name,
    }));
  }

  /** How many orders there are with this status (mine, or all the person may see). */
  async count(user: SessionUser, filter: { mine?: boolean; status?: "open" | "closed" | "cancelled" }) {
    const count = await this.prisma.db.order.count({
      where: { ...orderAccess(user), status: filter.status ?? "open", ...(filter.mine ? { inquiry: { assigneeId: user.id } } : {}) },
    });
    return { count };
  }

  /**
   * Orders with their stage, money due and what each needs now.
   * status: open (the board: Confirmed, In production, Shipped), closed (Done) or cancelled.
   */
  async list(
    user: SessionUser,
    filter: {
      mine?: boolean;
      /** "all": every status. */
      status?: "open" | "closed" | "cancelled" | "all";
      stage?: OrderStage;
      lateOnly?: boolean;
      recent?: boolean;
      limit?: number;
      skip?: number;
      ids?: string[];
      /** A search (refNo, customer, inquiry). */
      q?: string;
      customerId?: string;
      /** Who handles the order's inquiry. */
      assigneeId?: string;
    },
  ) {
    const rows = await this.prisma.db.order.findMany({
      where: {
        ...orderAccess(user),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
        ...(filter.assigneeId && !filter.mine ? { inquiry: { assigneeId: filter.assigneeId } } : {}),
        ...(filter.ids ? { id: { in: filter.ids } } : {}),
        ...(filter.status === "all" ? {} : { status: filter.status ?? "open" }),
        ...(filter.stage ? { stage: filter.stage } : {}),
        ...(filter.mine ? { inquiry: { assigneeId: user.id } } : {}),
        ...orderSearch(filter.q),
      },
      include: orderInclude,
      // Waiting longest first on the board; the latest first for Done.
      orderBy: [{ stageSince: filter.recent ? "desc" : "asc" }, { id: "asc" }],
      skip: filter.skip,
      // Every order asked for unless a limit is given: a silent 300 left the board, the Record payment list and
      // the export short (review 24 Nov: 300 of 532 open orders on the board, SO-2026-0512 not offered).
      take: filter.limit,
    });
    const settings = await this.settings.get();
    const days = settings.reminders;
    const fx = fxOf(settings, await this.limits.allows("expenses"));
    const today = this.clock.today();
    const features = await this.limits.features();
    const chases = await chasesOf(this.prisma.db, rows.map((o) => ({ id: o.id, settledMinor: positionOf(o, fx).settledMinor })), today);
    const items = rows.map((o) => {
      const p = positionOf(o, fx);
      return {
        id: o.id,
        refNo: o.refNo,
        status: o.status,
        stage: o.stage,
        /** Where it stands in one word (orderWord): what the lists, the board and the order's page all show. */
        word: orderWord(wordFactsOf(o), features),
        stageSince: dateIn(o.stageSince, this.clock.timeZone),
        customer: o.customer,
        inquiry: o.inquiry,
        orderedOn: fromDbDate(o.orderedOn),
        readyOn: readyOnOf(o),
        shippedOn: shipFacts(o.shipments).shippedOn,
        currency: o.currency,
        total: o.total.toFixed(2),
        received: fromMinor(p.settledMinor),
        charged: fromMinor(p.chargedMinor),
        due: fromMinor(p.dueMinor),
        next: this.nextOf(o),
        needs: orderNeeds(this.facts(o, fx, chases.get(o.id)), today, days),
      };
    });
    return filter.lateOnly ? items.filter((i) => i.needs?.late) : items;
  }

  /**
   * The orders list, a page at a time: ?status=open (the default) | late | closed | cancelled | all, with
   * mine and a search, and how many each status chip holds for the same search. Late is worked out from
   * what each open order needs (not stored), so the open orders are read for it; the open and late lists
   * show the late ones first, then by when the next thing is needed.
   */
  async page(
    user: SessionUser,
    q: {
      status: "open" | "late" | "closed" | "cancelled" | "all";
      stage?: OrderStage;
      customer?: string;
      assignee?: string;
      mine?: boolean;
      q?: string;
      page: number;
      pageSize: number;
      sort?: "order" | "date" | "total" | "due";
      dir?: "asc" | "desc";
    },
  ) {
    const where: Prisma.OrderWhereInput = {
      ...orderAccess(user),
      ...(q.mine ? { inquiry: { assigneeId: user.id } } : q.assignee ? { inquiry: { assigneeId: q.assignee } } : {}),
      ...(q.customer ? { customerId: q.customer } : {}),
      ...orderSearch(q.q),
    };
    const narrow = { mine: q.mine, q: q.q, customerId: q.customer, assigneeId: q.mine ? undefined : q.assignee };
    const [open, closed, cancelled, openRows] = await Promise.all([
      this.prisma.db.order.count({ where: { ...where, status: "open" } }),
      this.prisma.db.order.count({ where: { ...where, status: "closed" } }),
      this.prisma.db.order.count({ where: { ...where, status: "cancelled" } }),
      this.list(user, { ...narrow, status: "open", limit: 1000 }),
    ]);
    const late = openRows.filter((o) => o.needs?.late);
    // The chips count by the worked-out word (what each row shows), not the stored stage.
    const at = (o: (typeof openRows)[number]) => orderWordColumn(o.word);
    const stages = Object.fromEntries(ORDER_STAGES.map((st) => [st, openRows.filter((o) => at(o) === st).length])) as Record<OrderStage, number>;
    const counts = { open, late: late.length, closed, cancelled, all: open + closed + cancelled, ...stages, lateInProduction: openRows.filter((o) => at(o) === "in_production" && o.needs?.late).length };
    const skip = (q.page - 1) * q.pageSize;
    const urgentFirst = (a: (typeof openRows)[number], b: (typeof openRows)[number]) =>
      Number(!!b.needs?.late) - Number(!!a.needs?.late) || (a.needs?.due ?? "9999").localeCompare(b.needs?.due ?? "9999");
    const pick = q.status === "late" ? late : q.stage ? openRows.filter((o) => at(o) === q.stage) : openRows;
    // A column chosen: by it (ties by number), up or down; else the late first.
    const sign = q.dir === "desc" ? -1 : 1;
    const byColumn = (a: (typeof openRows)[number], b: (typeof openRows)[number]) =>
      sign *
        (q.sort === "order"
          ? a.refNo.localeCompare(b.refNo)
          : q.sort === "date"
            ? a.orderedOn.localeCompare(b.orderedOn)
            : q.sort === "total"
              ? Number(a.total) - Number(b.total)
              : Number(a.due) - Number(b.due)) || a.refNo.localeCompare(b.refNo);
    const rows =
      q.status === "open" || q.status === "late"
        ? pick.sort(q.sort ? byColumn : urgentFirst).slice(skip, skip + q.pageSize)
        : await this.list(user, { ...narrow, status: q.status, recent: true, skip, limit: q.pageSize });
    const total = q.status === "open" || q.status === "late" ? pick.length : counts[q.status];
    // Each row's purchase orders (PO-2026-0044), for the list's Purchase order column.
    const pos = await this.prisma.db.purchaseOrder.findMany({
      where: { orderId: { in: rows.map((r) => r.id) } },
      select: { orderId: true, number: true },
      orderBy: { number: "asc" },
    });
    const withPos = rows.map((r) => ({ ...r, purchaseOrders: pos.filter((p) => p.orderId === r.id).map((p) => p.number) }));
    return { rows: withPos, total, page: q.page, pageSize: q.pageSize, counts };
  }

  /** "My to-do": what each open order I handle needs, late ones first, then by date. */
  async todo(user: SessionUser) {
    // Closed orders appear only while money is still owed on them: the database picks those, so years
    // of finished orders are not read on every Home.
    const due = await ordersWithMoneyDue(this.prisma, fxOf(await this.settings.get(), await this.limits.allows("expenses")));
    const all = [...(await this.list(user, { mine: true })), ...(await this.list(user, { mine: true, status: "closed", ids: due }))];
    const today = this.clock.today();
    const soon = (await this.settings.get()).reminders.dueSoonDays;
    // A supplier's part (the advance, the balance on the ready date) due soon or late, for people who see supplier money.
    if (can(user, "sourcing.manage")) {
      const { sales } = await this.settings.get();
      const open = all.filter((x) => x.status === "open");
      // Every open order's payment plans in one read, not one read per order.
      const plans = await supplierPlansFor(this.prisma.db, open.map((i) => i.id), sales.supplierAdvancePercent, today, soon, fxOf(await this.settings.get(), await this.limits.allows("expenses")));
      for (const i of open) {
        for (const p of plans.get(i.id) ?? []) {
          const n = p.next;
          if (!n?.due || (n.status !== "due" && n.status !== "late")) continue;
          if (!i.needs || n.due < i.needs.due) i.needs = { title: `Pay ${p.supplier.name}: ${n.label} ${formatMinor(toMinor(n.open), p.currency)}`, due: n.due, late: n.due < today };
        }
      }
    }
    const items = all.filter((i) => i.needs);
    return items.sort((a, b) => Number(b.needs!.late) - Number(a.needs!.late) || a.needs!.due.localeCompare(b.needs!.due));
  }

  /* ---------------------------------------------------------------- moving */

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
      const m = this.moneyOf(o, fxOf(await this.settings.get(), await this.limits.allows("expenses")));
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
  private async freezePacking(tx: Tx, orderId: string, byId: string) {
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

  /** The goods lines of an order the person may change (not cancelled), locked for this transaction. */
  private async goodsLinesFor(tx: Tx, user: SessionUser, id: string, lineIds: string[]) {
    await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
    const o = await this.load(user, id, tx);
    if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
    const byId = new Map(o.lines.filter((l) => l.type === "goods").map((l) => [l.id, l]));
    for (const lineId of lineIds)
      if (!byId.has(lineId)) throw new DomainError("Only the items of this order can be received or packed.");
    if (new Set(lineIds).size !== lineIds.length) throw new DomainError("Each item can appear only once.");
    return { o, byId };
  }

  /** How many of each goods line came in from the supplier so far (totals, not additions). */
  async recordReceipt(user: SessionUser, id: string, input: ReceiptInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    const today = this.clock.today();
    const on = input.on ?? today;
    if (on > today) throw new DomainError("The date cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const { o, byId } = await this.goodsLinesFor(
        tx,
        user,
        id,
        input.lines.map((l) => l.lineId),
      );
      const changes: string[] = [];
      for (const r of input.lines) {
        const line = byId.get(r.lineId)!;
        if (r.receivedQty > qty(line.quantity))
          throw new DomainError(
            `${line.description.split("\n")[0]}: ${r.receivedQty} is more than the ${trimQty(line.quantity)} ${line.unit} ordered.`,
          );
        if (r.receivedQty === qty(line.receivedQty)) continue;
        await tx.orderLine.update({
          where: { id: line.id },
          data: { receivedQty: r.receivedQty, receivedOn: r.receivedQty > 0 ? toDbDate(on) : null },
        });
        changes.push(`${line.description.split("\n")[0]!.slice(0, 40)} ${trimQty(line.receivedQty)} → ${r.receivedQty}`);
      }
      if (changes.length)
        await this.audit.record(tx, {
          userId: user.id,
          action: "goods_received",
          entityType: "order",
          entityId: o.id,
          summary: `${o.refNo}: received from the supplier (${on}): ${changes.join("; ")}`,
        });
    });
    return this.get(user, id);
  }

  /** The packing list: packages, weights and volume per goods line, the container and the shipping marks. */
  async savePacking(user: SessionUser, id: string, input: PackingInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    await this.prisma.tx(async (tx) => {
      const { o, byId } = await this.goodsLinesFor(
        tx,
        user,
        id,
        input.lines.map((l) => l.lineId),
      );
      for (const p of input.lines) {
        if (p.netWeightKg !== null && p.grossWeightKg !== null && p.netWeightKg > p.grossWeightKg)
          throw new DomainError(`${byId.get(p.lineId)!.description.split("\n")[0]}: the net weight cannot be more than the gross weight.`);
        // Given as the item's totals: its rows (with their sizes) stay when the totals are what they add up to.
        const rows = rowsFromTotals(byId.get(p.lineId)!.cases.map(caseRowOf), p);
        if (rows) await setLineCases(tx, p.lineId, rows);
      }
      const complete = await this.packedNow(tx, o);
      await tx.order.update({ where: { id: o.id }, data: { shippingMarks: input.shippingMarks } });
      // The container is the shipment's: sent here (older clients), it is saved on Shipment 1.
      if (input.containerNo !== undefined && input.containerNo !== shipFacts(o.shipments).containerNo)
        await onPrimaryShipment(tx, o, { containerNo: input.containerNo });
      await this.freezePacking(tx, o.id, user.id);
      await this.audit.record(tx, {
        userId: user.id,
        action: "packing_list",
        entityType: "order",
        entityId: o.id,
        summary: `${o.refNo}: packing list ${complete ? "saved" : "saved (not complete: some items have no packages)"}`,
      });
    });
    return this.get(user, id);
  }

  /**
   * The packing case by case (PUT /orders/:id/cases): for each item sent, its rows as the packing list prints
   * them (case number, how many, packed in, each case's size in mm, weights; the volume worked out from the
   * size). The items' totals follow; the other items stay as they are.
   */
  async saveCases(user: SessionUser, id: string, input: LineCasesInput) {
    if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    await this.prisma.tx(async (tx) => {
      const { o, byId } = await this.goodsLinesFor(
        tx,
        user,
        id,
        input.lines.map((l) => l.lineId),
      );
      // A package goes only in one of this order's shipments.
      const given = [...new Set(input.lines.flatMap((l) => l.cases.map((c) => c.shipmentId).filter((s): s is string => !!s)))];
      if (given.length) {
        const found = await tx.shipment.count({ where: { orderId: o.id, id: { in: given } } });
        if (found !== given.length) throw new DomainError("A package is in a shipment of another order.");
      }
      const said: string[] = [];
      for (const l of input.lines) {
        const line = byId.get(l.lineId)!;
        const before = caseTotals(line.cases.map(caseRowOf));
        const t = await setLineCases(tx, l.lineId, l.cases);
        const name = line.description.split("\n")[0]!.slice(0, 40);
        const sum = (x: typeof t) =>
          [`${x.packages ?? 0} package${x.packages === 1 ? "" : "s"}`, x.cbm !== null ? `${x.cbm} m³` : null, x.grossWeightKg !== null ? `${x.grossWeightKg} kg` : null]
            .filter(Boolean)
            .join(" · ");
        said.push(`${name}: ${sum(before)} → ${sum(t)}`);
      }
      const complete = await this.packedNow(tx, o);
      await this.freezePacking(tx, o.id, user.id);
      await this.audit.record(tx, {
        userId: user.id,
        action: "packing_list",
        entityType: "order",
        entityId: o.id,
        summary: `${o.refNo}: packing list package by package, ${said.join("; ")}${complete ? "" : " (not complete: some items have no packages)"}`,
      });
    });
    return this.get(user, id);
  }

  /**
   * The order is packed once every goods line has its packages counted (or is inside another's package); answers
   * whether it is. Packages inside others are checked here, after every change to the packing.
   */
  private async packedNow(tx: Tx, o: { id: string; packedAt: Date | null }) {
    const complete = await settlePackages(tx, o.id);
    await tx.order.update({ where: { id: o.id }, data: { packedAt: complete ? (o.packedAt ?? new Date()) : null } });
    return complete;
  }

  /** What the screens show of the lines for this person and company. */
  private async lineShows(user: SessionUser): Promise<LineShows> {
    return { delivered: await this.limits.allows("delivery_sat"), supplierPrices: can(user, "sourcing.manage") };
  }

  /**
   * One goods line, changed in a step's line table: what came in from the
   * supplier (Production), its packing (Shipping) or what reached the customer
   * (Delivery & SAT). Only the fields sent change. Same rules and history as
   * the whole-list saves (PUT receipt / packing); answers the line and the
   * order's goods summary.
   */
  async editLine(user: SessionUser, lineId: string, input: OrderLineInput) {
    if (input.set === "delivered") {
      await this.limits.require("delivery_sat");
      if (!can(user, "delivery.manage")) throw new ForbiddenError("You cannot manage delivery and SAT.");
    } else if (input.set === "customs") {
      if (!can(user, "documents.manage")) throw new ForbiddenError("You cannot make documents.");
    } else if (!can(user, "orders.update")) throw new ForbiddenError("You cannot change orders.");
    const today = this.clock.today();
    const orderId = await this.prisma.tx(async (tx) => {
      // Another company's line, or a line that does not exist, is not found (row-level security).
      const found = await tx.orderLine.findFirst({ where: { id: lineId }, select: { orderId: true } });
      if (!found) throw new NotFoundError("Item");
      const { o, byId } = await this.goodsLinesFor(tx, user, found.orderId, [lineId]);
      const line = byId.get(lineId)!;
      const name = line.description.split("\n")[0]!.slice(0, 40);
      const of = qty(line.quantity);
      const more = (n: number) =>
        new DomainError(`${line.description.split("\n")[0]}: ${n} is more than the ${trimQty(line.quantity)} ${line.unit} ordered.`);
      const record = (action: string, summary: string, oldValues: Record<string, unknown>, newValues: Record<string, unknown>) =>
        this.audit.record(tx, { userId: user.id, action, entityType: "order", entityId: o.id, summary, oldValues, newValues });

      if (input.set === "received") {
        const was = { receivedQty: qty(line.receivedQty), receivedOn: fromDbDateOrNull(line.receivedOn) };
        const got = input.receivedQty ?? was.receivedQty;
        if (got > of) throw more(got);
        if (input.receivedOn && input.receivedOn > today) throw new DomainError("The date cannot be in the future.");
        if (input.receivedOn && got === 0) throw new DomainError("Enter how many came in before the date.");
        // A new quantity is dated today unless a date comes with it; nothing in, no date.
        let on = input.receivedOn !== undefined ? input.receivedOn : got !== was.receivedQty ? today : was.receivedOn;
        if (got === 0) on = null;
        else on ??= today;
        if (got === was.receivedQty && on === was.receivedOn) return o.id;
        await tx.orderLine.update({ where: { id: line.id }, data: { receivedQty: got, receivedOn: toDbDateOrNull(on) } });
        const what =
          got !== was.receivedQty ? `${name} ${trimQty(line.receivedQty)} → ${got}` : `${name} received on ${was.receivedOn ?? "—"} → ${on}`;
        await record("goods_received", `${o.refNo}: received from the supplier (${on ?? "nothing in"}): ${what}`, { lineId, ...was }, { lineId, receivedQty: got, receivedOn: on });
        return o.id;
      }

      if (input.set === "customs") {
        const was = { hsCode: line.hsCode, hsCodeCn: line.hsCodeCn, descriptionZh: line.descriptionZh };
        const next = { ...was };
        for (const k of ["hsCode", "hsCodeCn", "descriptionZh"] as const) if (input[k] !== undefined) next[k] = input[k];
        // China's the same as the customer's: kept empty (it follows the customer's).
        if (next.hsCodeCn && next.hsCode && hsDigits(next.hsCodeCn) === hsDigits(next.hsCode)) next.hsCodeCn = null;
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== was[k]);
        if (!changed.length) return o.id;
        // Chinese typed or changed here is staff's (checked); cleared, nobody's.
        const zhBy = changed.includes("descriptionZh") ? (next.descriptionZh ? "staff" : null) : undefined;
        await tx.orderLine.update({ where: { id: line.id }, data: { ...next, ...(zhBy !== undefined ? { zhBy } : {}) } });
        // Kept for the translator too: the same item on the next order gets this Chinese.
        if (zhBy === "staff" && next.descriptionZh) await rememberZh(tx, line.description, next.descriptionZh, user.id);
        const label: Record<keyof typeof next, string> = { hsCode: "HS code", hsCodeCn: "China's HS code", descriptionZh: "Chinese name" };
        const said = (k: keyof typeof next, v: string | null) => (k === "descriptionZh" ? (v ? `"${v.split("\n")[0]!.slice(0, 40)}"` : "—") : (v ?? "—"));
        await record(
          "customs_names",
          `${o.refNo}: ${name}: ${changed.map((k) => `${label[k]} ${said(k, was[k])} → ${said(k, next[k])}`).join(", ")}`,
          { lineId, ...Object.fromEntries(changed.map((k) => [k, was[k]])) },
          { lineId, step: "documents", ...Object.fromEntries(changed.map((k) => [k, next[k]])) },
        );
        return o.id;
      }

      if (input.set === "packing") {
        const num = (d: { toString(): string } | null) => (d === null ? null : Number(d.toString()));
        const was = {
          packages: line.packages,
          packageType: line.packageType,
          netWeightKg: num(line.netWeightKg),
          grossWeightKg: num(line.grossWeightKg),
          cbm: num(line.cbm),
        };
        const next = { ...was };
        for (const k of ["packages", "packageType", "netWeightKg", "grossWeightKg", "cbm"] as const)
          if (input[k] !== undefined) (next as Record<string, unknown>)[k] = input[k];
        // As on the whole packing list: packages without a type are cartons.
        if (next.packages && !next.packageType) next.packageType = "Carton";
        if (next.netWeightKg !== null && next.grossWeightKg !== null && next.netWeightKg > next.grossWeightKg)
          throw new DomainError(`${line.description.split("\n")[0]}: the net weight cannot be more than the gross weight.`);
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== was[k]);
        if (!changed.length) return o.id;
        // Kept as rows (the item's totals follow them).
        const rows = rowsFromTotals(line.cases.map(caseRowOf), next);
        if (rows) await setLineCases(tx, line.id, rows);
        const complete = await this.packedNow(tx, o);
        const label: Record<keyof typeof next, string> = {
          packages: "packages",
          packageType: "packed in",
          netWeightKg: "net kg",
          grossWeightKg: "gross kg",
          cbm: "CBM",
        };
        await record(
          "packing_list",
          `${o.refNo}: packing list, ${name}: ${changed.map((k) => `${label[k]} ${was[k] ?? "—"} → ${next[k] ?? "—"}`).join(", ")}${complete ? "" : " (not complete: some items have no packages)"}`,
          { lineId, ...Object.fromEntries(changed.map((k) => [k, was[k]])) },
          { lineId, ...Object.fromEntries(changed.map((k) => [k, next[k]])) },
        );
        return o.id;
      }

      const was = {
        deliveredQty: qty(line.deliveredQty),
        condition: (line.deliveredCondition as LineCondition | null) ?? null,
        note: line.deliveryNote,
      };
      const next = {
        deliveredQty: input.deliveredQty ?? was.deliveredQty,
        condition: input.condition !== undefined ? input.condition : was.condition,
        note: input.note !== undefined ? input.note : was.note,
      };
      if (next.deliveredQty > of) throw more(next.deliveredQty);
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== was[k]);
      if (!changed.length) return o.id;
      await tx.orderLine.update({
        where: { id: line.id },
        data: { deliveredQty: next.deliveredQty, deliveredCondition: next.condition, deliveryNote: next.note },
      });
      const parts = [
        `${next.deliveredQty} of ${trimQty(line.quantity)} ${line.unit}`,
        next.condition ? LINE_CONDITION_LABEL[next.condition].toLowerCase() : null,
        changed.includes("note") ? (next.note ? `note "${next.note}"` : "note cleared") : null,
      ].filter(Boolean);
      await record(
        "delivered",
        `${o.refNo}: delivered, ${name}: ${parts.join(", ")}`,
        { lineId, ...Object.fromEntries(changed.map((k) => [k, was[k]])) },
        { lineId, step: "delivery", ...Object.fromEntries(changed.map((k) => [k, next[k]])) },
      );
      return o.id;
    });
    const o = await this.load(user, orderId);
    const numbers = orderLineNumbers(o.lines);
    const at = o.lines.findIndex((l) => l.id === lineId);
    return { line: lineView(o.lines[at]!, numbers[at]!, await this.lineShows(user)), goods: goodsSummary(o) };
  }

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
