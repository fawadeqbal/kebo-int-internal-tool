import { Injectable } from "@nestjs/common";
import { decimalToMinor, livePart, fromDbDate, fromDbDateOrNull, toDbDate, toDbDateOrNull, type Prisma, routeOf, termsSelect, type WithTerms } from "@kebo/database";
import { bankStepsFor, BANK_STEP_LABEL, can, CLAIM_STATUS_LABEL, documentDone, DEFAULT_SAT_CHECKS, deliveryConditionOf, flowSteps, ORDER_DOCUMENT_LABEL, portsOf, appMakesDocument, PAYMENT_ROUTE_SHORT, balanceWhenOf, lcChecksLine, documentsInUse, routeFromQuotation, routeSummary, type BankContractInput, type BankStepInput, type BankStepKind, type ClaimStatus, type FlowFacts, type OrderStage, type SatResult, type ShipMode, type ShipmentStatus, type ClaimInput, type ClaimUpdateInput, type DeliveryAllGoodInput, type DeliveryInput, type SatAllPassedInput, type SupplierOrderInput, type OrderDocumentInput, type OrderDocumentKind, type OrderDocumentStatus, type OrderDocumentUpdateInput, type PaymentRouteInput, type Permission, type PlanFeature, type SatInput, type ShipmentInput, type ShipmentUpdateInput, type SendPurchaseOrderInput, type SupplierTermsInput, leadWords, warrantyLine, shipmentIn, shipmentLeft, STORED } from "@kebo/shared";
import { fromMinor } from "@kebo/money";
import { addDays, daysBetween, DomainError, ForbiddenError, GateError, NotFoundError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { setPaymentTerms } from "../orders/payment-terms";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import { LimitsService } from "../../common/company/limits.service";
import type { SessionUser } from "../../common/auth/session-user";
import { orderAccess } from "../../common/auth/order-access";
import { OrdersService } from "../orders/orders.service";
import type { DomainEvent } from "../../common/events/event-bus";
import { SettingsService } from "../settings/settings.service";
import { lcChecksOf, rebuildRoutePlan, termsOf } from "../billing/api";
import { supplierPlansOf } from "../billing/api";
import { requireReason } from "../../common/audit/reason";
import { advancePaidOn, copyOfOffer, supplierAgreed, offerTermsSelect, poTermsSelect, readyFromLead, type OfferTermsRow } from "./supplier-terms";
import { readyByOf, readyOnOf, readySelect } from "@kebo/database";
import { chargedExpenses, fxOf, positionOf, type PositionFacts, type MoneyCtx } from "../billing/api";
import { seedSupplierPlans } from "../billing/api";
import { onPrimaryShipment, SHIPMENT_ORDER } from "../orders/shipment-facts";
import { addDocument, changeDocument, removeDocument } from "../documents/api";
import { ShipmentCosts } from "../money/shipment-costs.service";

const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

type FlowAction =
  "route" | "bank_contract" | "supplier_order" | "purchase_order" | "production" | "shipment" | "document" | "bank_step" | "delivery" | "sat" | "claim";

/** The words an order's history says when what was agreed with a supplier changes (and counts them by). */
export const SUPPLIER_TERMS_CHANGED = "what was agreed with";

const warrantyLineOf = (t: { warrantyMonths: number | null; warrantyFrom: string | null; warranty: string | null }) => warrantyLine(t);

/** What the step line is worked out from (see @kebo/shared flowSteps), for one order with its flow rows. */
interface FlowRows {
  stage: OrderStage;
  status: string;
  paymentTerms: WithTerms["paymentTerms"];
  supplierOrderedOn: Date | null;
  /** Each supplier's ready date, and the suppliers on the lines (the order's ready date is the latest). */
  suppliers: { supplierId: string | null; readyOn: Date | null }[];
  /** The lines: whose supplier makes each, and (goods) how much of it came from the supplier. */
  lines: { supplierId: string | null; type: string; quantity: Prisma.Decimal; receivedQty: Prisma.Decimal | null }[];
  proformaNo: string | null;
  packedAt: Date | null;
  delivery: { deliveredOn: Date | null; satDoneOn: Date | null } | null;
  shipments: { mode: ShipMode; status: ShipmentStatus }[];
  documents: { kind: OrderDocumentKind; status: OrderDocumentStatus }[];
  bankSteps: { step: BankStepKind }[];
  satChecks: { result: SatResult }[];
  // As stored: "with_factory" until R3c of the rename.
  claims: { status: string }[];
}

/** Why a kind the app makes is not recorded by hand. */
function madeByTheApp(kind: OrderDocumentKind) {
  const label = ORDER_DOCUMENT_LABEL[kind];
  return `The ${label.charAt(0).toLowerCase()}${label.slice(1)} is made by the app, so it is not recorded by hand: ${
    kind === "proforma_invoice"
      ? "issue it on the order"
      : kind === "packing_list"
        ? "fill in the packing on Shipping; it is final once the order ships"
        : "make it final on its page"
  }. A signed or stamped copy goes to its document or the order's files.`;
}

/** A paper of the shipment's set is in: recorded as done, or the order's own proforma / packing list made. */
function documentIn(o: Pick<FlowRows, "documents" | "proformaNo" | "packedAt">, kind: OrderDocumentKind) {
  const rows = o.documents.filter((d) => d.kind === kind);
  if (rows.length) return rows.some((d) => documentDone(d.status));
  return kind === "proforma_invoice" ? !!o.proformaNo : kind === "packing_list" ? !!o.packedAt : false;
}

/** `papersOff`: Settings › Papers we use (switched-off papers are not counted unless already in). */
export function factsOf(o: FlowRows, depositIn: boolean, papersOff: readonly string[] = []): FlowFacts {
  const route = routeOf(o);
  // The shipments come in their order (SHIPMENT_ORDER): Shipment 1 first.
  const required = documentsInUse(route, o.shipments[0]?.mode ?? "sea", papersOff, (k) => documentIn(o, k));
  const ready = required.filter((kind) => documentIn(o, kind)).length;
  const bankKinds = bankStepsFor(route);
  const goods = o.lines.filter((l) => l.type === "goods");
  return {
    stage: o.stage,
    cancelled: o.status === "cancelled",
    route,
    depositIn,
    supplierOrderedOn: fromDbDateOrNull(o.supplierOrderedOn),
    production: { lines: goods.length, received: goods.filter((l) => Number(l.receivedQty) >= Number(l.quantity)).length },
    readyOn: readyOnOf(o),
    shipments: {
      total: o.shipments.length,
      departed: o.shipments.filter((s) => shipmentLeft(s.status)).length,
      arrived: o.shipments.filter((s) => shipmentIn(s.status)).length,
    },
    documents: { required: required.length, ready },
    bankSteps: { required: bankKinds.length, done: o.bankSteps.filter((b) => bankKinds.includes(b.step)).length },
    deliveredOn: fromDbDateOrNull(o.delivery?.deliveredOn),
    sat: {
      total: o.satChecks.length,
      passed: o.satChecks.filter((c) => c.result === "pass").length,
      failed: o.satChecks.filter((c) => c.result === "fail").length,
      doneOn: fromDbDateOrNull(o.delivery?.satDoneOn),
    },
    openClaims: o.claims.filter((c) => c.status === "open" || STORED.claimStatus.read(c.status) === "with_supplier").length,
  };
}

/** The deposit (the plan's deposit row, else the accepted %; with no deposit: everything) has come in, as orderPosition says. */
function depositInOf(o: PositionFacts, fx: MoneyCtx) {
  return positionOf(o, fx).depositReceived;
}

interface DocumentView {
  /** Null: not recorded yet (a paper the shipment needs, or one the system prints). */
  id: string | null;
  kind: OrderDocumentKind;
  label: string;
  required: boolean;
  status: OrderDocumentStatus;
  number: string | null;
  issuedOn: string | null;
  shipmentId: string | null;
  note: string | null;
  /** Kept elsewhere: where it is. */
  keptWhere: string | null;
  /** Made by the app: the final paper. */
  paperId: string | null;
  file: { id: string; name: string; size: number } | null;
  printable: "proforma" | "packing-list" | null;
}

/** Papers the system makes itself from the order (printed from the order page). */
const SYSTEM_DOCUMENTS: Partial<Record<OrderDocumentKind, "proforma" | "packing-list">> = {
  proforma_invoice: "proforma",
  packing_list: "packing-list",
};

/**
 * The order flow after the customer accepts: how the customer pays, the supplier
 * order, production, shipments, the document set and its trip through the banks,
 * delivery, the site acceptance test and claims.
 *
 * Who may do what is checked twice: the route's @RequirePermissions/@RequireFeature,
 * and here (the same rules for any caller). Rows are company rows under row-level
 * security; every change is written to the order's history.
 */
@Injectable()
export class FlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly limits: LimitsService,
    private readonly orders: OrdersService,
    private readonly settings: SettingsService,
    private readonly shipmentCosts: ShipmentCosts,
  ) {}

  /* ---------------------------------------------------------------- guards */

  private async must(user: SessionUser, permission: Permission, feature: PlanFeature | null, what: string) {
    if (feature) await this.limits.require(feature);
    if (!can(user, permission)) throw new ForbiddenError(`You cannot ${what}.`);
  }

  /** The order, locked for the change, if the person may see it and it is not cancelled. */
  private async lockOrder(tx: Tx, user: SessionUser, id: string) {
    await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
    const o = await tx.order.findFirst({ where: { id, ...orderAccess(user) }, include: { paymentTerms: true } });
    if (!o) throw new NotFoundError("Order");
    if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
    return o;
  }

  /** Each change has its own action (flow.route, flow.shipment…), so the order's history can show it under its step. */
  private async log(
    tx: Tx,
    user: SessionUser,
    orderId: string,
    action: FlowAction,
    summary: string,
    oldValues?: object,
    newValues?: object,
  ) {
    await this.audit.record(tx, {
      userId: user.id,
      action: `flow.${action}`,
      entityType: "order",
      entityId: orderId,
      summary,
      oldValues: oldValues as Record<string, unknown> | undefined,
      newValues: newValues as Record<string, unknown> | undefined,
    });
  }

  /* ---------------------------------------------------------------- reading */

  /** Everything after the quotation for one order, only the modules the company has. */
  async get(user: SessionUser, id: string) {
    const o = await this.prisma.db.order.findFirst({
      where: { id, ...orderAccess(user) },
      include: {
        allocations: { where: livePart },
        bankContract: true,
        receivables: { orderBy: { sortOrder: "asc" }, select: { amount: true, dueRule: true, part: true } },
        expenses: chargedExpenses,
        // Shipment 1 (the primary: the first made) first.
        shipments: { orderBy: SHIPMENT_ORDER },
        documents: {
          orderBy: [{ kind: "asc" }, { updatedAt: "asc" }],
          include: { attachment: { select: { id: true, fileName: true, size: true, deletedAt: true } } },
        },
        bankSteps: true,
        satChecks: { orderBy: { sortOrder: "asc" } },
        claims: { orderBy: { openedOn: "desc" } },
        delivery: { include: { satEngineer: { select: { id: true, name: true } } } },
        paymentTerms: true,
        // Their suppliers (ready dates) and, for the goods, what arrived (the delivery's condition is theirs).
        lines: {
          select: {
            supplierId: true,
            supplier: { select: { id: true, name: true } },
            type: true,
            quantity: true,
            receivedQty: true,
            deliveredQty: true,
            deliveredCondition: true,
          },
        },
        ...readySelect,
      },
    });
    if (!o) throw new NotFoundError("Order");
    const features = await this.limits.features();
    const has = (f: PlanFeature) => !features || features.includes(f);

    const settings = await this.settings.get();
    const depositIn = depositInOf(o, fxOf(settings, await this.limits.allows("expenses")));

    const route = routeOf(o);
    const mode = o.shipments[0]?.mode ?? "sea";
    const required = documentsInUse(route, mode, settings.papers.off, (k) => documentIn(o, k));
    const documents = this.documentSet(o, required);
    const bankKinds = bankStepsFor(route);
    const bankSteps = bankKinds.map((step) => {
      const s = o.bankSteps.find((b) => b.step === step);
      return {
        step,
        label: BANK_STEP_LABEL[step],
        doneOn: fromDbDateOrNull(s?.doneOn),
        courier: s?.courier ?? null,
        reference: s?.reference ?? null,
        note: s?.note ?? null,
        /** "Money reached us": the payment that recorded it (the step is ticked by recording it). */
        paymentId: s?.allocationId ?? null,
      };
    });

    const shipments = o.shipments.map((s, i) => ({
      id: s.id,
      /** 1 for Shipment 1 (the primary: what the papers print), 2… */
      n: i + 1,
      mode: s.mode,
      status: s.status,
      forwarder: s.forwarder,
      bookingNo: s.bookingNo,
      blNo: s.blNo,
      vessel: s.vessel,
      portOfLoading: s.portOfLoading,
      portOfDischarge: s.portOfDischarge,
      containerNo: s.containerNo,
      containerType: s.containerType,
      sealNo: s.sealNo,
      loadedOn: fromDbDateOrNull(s.loadedOn),
      vgmKg: s.vgmKg === null ? null : s.vgmKg.toString(),
      etd: fromDbDateOrNull(s.etd),
      eta: fromDbDateOrNull(s.eta),
      departedOn: fromDbDateOrNull(s.departedOn),
      arrivedOn: fromDbDateOrNull(s.arrivedOn),
      note: s.note,
      forwarderContact: s.forwarderContact,
      forwarderPhone: s.forwarderPhone,
      customsBroker: s.customsBroker,
      trackingNo: s.trackingNo,
      freightAmount: s.freightAmount === null ? null : s.freightAmount.toString(),
      freightCurrency: s.freightCurrency,
      insurer: s.insurer,
      insurancePolicyNo: s.insurancePolicyNo,
      freightTerms: s.freightTerms,
      insuredValue: s.insuredValue === null ? null : s.insuredValue.toString(),
      insurancePremium: s.insurancePremium === null ? null : s.insurancePremium.toString(),
      insuranceCurrency: s.insuranceCurrency,
      customsDeclarationNo: s.customsDeclarationNo,
      clearedOn: fromDbDateOrNull(s.clearedOn),
    }));
    const sat = o.satChecks.map((c) => ({ id: c.id, item: c.item, result: c.result, note: c.note }));
    const claims = o.claims.map((c) => ({
      id: c.id,
      title: c.title,
      detail: c.detail,
      status: STORED.claimStatus.read(c.status) as ClaimStatus,
      statusLabel: CLAIM_STATUS_LABEL[STORED.claimStatus.read(c.status) as ClaimStatus],
      openedOn: fromDbDate(c.openedOn),
      resolvedOn: fromDbDateOrNull(c.resolvedOn),
      resolution: c.resolution,
      amount: c.amount === null ? null : c.amount.toFixed(2),
      currency: c.currency,
      bearer: STORED.bearer.read(c.bearer),
    }));
    const steps = flowSteps(factsOf(o, depositIn, settings.papers.off), features);

    const suppliers = [...new Map(o.lines.flatMap((l) => (l.supplier ? [[l.supplier.id, l.supplier] as const] : []))).values()];
    const b = o.bankContract;
    const terms = termsOf(o);
    const checks = has("bank_contracts") ? lcChecksOf({ ...o, readyOn: readyOnOf(o) }, settings.reminders.lcCourierDays) : null;
    return {
      orderId: o.id,
      refNo: o.refNo,
      steps,
      modules: {
        bankContracts: has("bank_contracts"),
        production: has("production"),
        shipping: has("shipping"),
        bankDocuments: has("bank_documents"),
        deliverySat: has("delivery_sat"),
      },
      payment: {
        route,
        routeLabel: route ? PAYMENT_ROUTE_SHORT[route] : null,
        /** Still the route the quotation's terms implied (the order started on it; changing it is fine). */
        fromQuotation: routeFromQuotation(terms, o.balanceTerms),
        /** The route's terms: informal balance before shipment or against the B/L copy; LC at sight or deferred N days. */
        balanceWhen: terms.balanceWhen,
        lcTerms: terms.lcTerms,
        lcDays: terms.lcDays,
        /** "LC, deferred 90 days". */
        summary: routeSummary(terms),
        /** The LC against the order (LC orders only): { key, label, ok (null: not known yet), detail }. */
        lcChecks: checks,
        lcChecksLine: checks ? lcChecksLine(checks) : null,
        depositIn,
        bankContract:
          has("bank_contracts") && b
            ? {
                number: b.number,
                status: b.status,
                customerBank: b.customerBank,
                customerBankAddress: b.customerBankAddress,
                ourBank: b.ourBank,
                reference: b.reference,
                amount: num(b.amount),
                currency: b.currency,
                openedOn: fromDbDateOrNull(b.openedOn),
                latestShipOn: fromDbDateOrNull(b.latestShipOn),
                expiresOn: fromDbDateOrNull(b.expiresOn),
                note: b.note,
              }
            : null,
      },
      factory: {
        orderedOn: fromDbDateOrNull(o.supplierOrderedOn),
        orderNo: o.supplierOrderNo,
        readyOn: readyOnOf(o),
        /** Each supplier's own ready date (the order's is the latest of them). */
        readyBy: readyByOf(o).map((r) => ({ supplierId: r.supplierId, name: suppliers.find((f) => f.id === r.supplierId)?.name ?? null, readyOn: r.readyOn })),
        suppliers: suppliers,
      },
      shipping: has("shipping") ? { shipments } : null,
      documents: has("bank_documents") ? { set: documents, bankSteps } : null,
      delivery: has("delivery_sat")
        ? {
            deliveredOn: fromDbDateOrNull(o.delivery?.deliveredOn),
            /** Worked out from the goods lines: the worst of them (null until a line is checked). */
            condition: deliveryConditionOf(o.lines.filter((l) => l.type === "goods")),
            note: o.delivery?.note ?? null,
            receivedBy: o.delivery?.receivedBy ?? null,
            satEngineer: o.delivery?.satEngineer ?? null,
            satPlannedOn: fromDbDateOrNull(o.delivery?.satPlannedOn),
            satDoneOn: fromDbDateOrNull(o.delivery?.satDoneOn),
            satSignedBy: o.delivery?.satSignedBy ?? null,
            installedOn: fromDbDateOrNull(o.delivery?.installedOn),
            warrantyMonths: o.delivery?.warrantyMonths ?? null,
            sat,
            suggestedSat: sat.length ? [] : [...DEFAULT_SAT_CHECKS],
            claims,
          }
        : null,
    };
  }

  /** The papers the shipment needs plus any others recorded, with where each stands. */
  private documentSet(
    o: {
      proformaNo: string | null;
      packedAt: Date | null;
      documents: {
        id: string;
        kind: OrderDocumentKind;
        title: string | null;
        number: string | null;
        issuedOn: Date | null;
        status: OrderDocumentStatus;
        shipmentId: string | null;
        note: string | null;
        keptWhere: string | null;
        paperId: string | null;
        attachment: { id: string; fileName: string; size: number; deletedAt: Date | null } | null;
      }[];
    },
    required: OrderDocumentKind[],
  ): DocumentView[] {
    const row = (d: (typeof o.documents)[number]): DocumentView => ({
      id: d.id,
      kind: d.kind,
      label: d.kind === "other" && d.title ? d.title : ORDER_DOCUMENT_LABEL[d.kind],
      required: required.includes(d.kind),
      status: d.status,
      number: d.number,
      issuedOn: fromDbDateOrNull(d.issuedOn),
      shipmentId: d.shipmentId,
      note: d.note,
      keptWhere: d.keptWhere,
      paperId: d.paperId,
      file: d.attachment && !d.attachment.deletedAt ? { id: d.attachment.id, name: d.attachment.fileName, size: d.attachment.size } : null,
      printable: SYSTEM_DOCUMENTS[d.kind] ?? null,
    });
    const out = required.flatMap((kind): DocumentView[] => {
      const rows = o.documents.filter((d) => d.kind === kind);
      if (rows.length) return rows.map(row);
      // Not recorded: the system's own papers stand as the order does.
      const system = SYSTEM_DOCUMENTS[kind];
      const status: OrderDocumentStatus =
        kind === "proforma_invoice"
          ? o.proformaNo
            ? "ready"
            : "missing"
          : kind === "packing_list"
            ? o.packedAt
              ? "ready"
              : "missing"
            : "missing";
      return [
        {
          id: null,
          kind,
          label: ORDER_DOCUMENT_LABEL[kind],
          required: true,
          status,
          number: kind === "proforma_invoice" ? o.proformaNo : null,
          issuedOn: null,
          shipmentId: null,
          note: null,
          keptWhere: null,
          paperId: null,
          file: null,
          printable: system ?? null,
        },
      ];
    });
    return [...out, ...o.documents.filter((d) => !required.includes(d.kind)).map(row)];
  }

  /**
   * The open orders' current step, for the orders board (columns by step): one
   * light query for up to 300 orders. Steps of switched-off modules are skipped.
   */
  async board(user: SessionUser, mine: boolean) {
    const rows = await this.prisma.db.order.findMany({
      where: { ...orderAccess(user), status: "open", ...(mine ? { inquiry: { assigneeId: user.id } } : {}) },
      select: {
        id: true,
        stage: true,
        status: true,
        ...termsSelect,
        supplierOrderedOn: true,
        ...readySelect,
        lines: { select: { supplierId: true, type: true, quantity: true, receivedQty: true } },
        proformaNo: true,
        packedAt: true,
        delivery: { select: { deliveredOn: true, satDoneOn: true } },
        total: true,
        currency: true,
        depositPercent: true,
        mainCurrency: true,
        mainRate: true,
        allocations: { where: livePart, select: { amount: true, bankCharges: true } },
        receivables: { orderBy: { sortOrder: "asc" }, select: { amount: true, part: true } },
        expenses: chargedExpenses,
        shipments: { orderBy: SHIPMENT_ORDER, select: { mode: true, status: true } },
        documents: { select: { kind: true, status: true } },
        bankSteps: { select: { step: true } },
        satChecks: { select: { result: true } },
        claims: { select: { status: true } },
      },
      orderBy: { stageSince: "asc" },
    });
    const [features, settings, expensesOn] = await Promise.all([this.limits.features(), this.settings.get(), this.limits.allows("expenses")]);
    const fx = fxOf(settings, expensesOn);
    return {
      items: rows.map((o) => {
        const steps = flowSteps(factsOf(o, depositInOf(o, fx), settings.papers.off), features);
        const current = steps.find((s) => s.state === "current") ?? null;
        return { id: o.id, current: current && { key: current.key, label: current.label, sub: current.sub } };
      }),
    };
  }

  /* ---------------------------------------------------------------- payment route, bank contract, supplier order */

  /**
   * The route and its terms build the plan: changing them rebuilds the
   * instalments not paid yet (payments stay). The papers word their payment
   * terms from the route; the order's balance terms stay as accepted.
   */
  async setRoute(user: SessionUser, id: string, input: PaymentRouteInput) {
    await this.must(user, "orders.update", null, "change orders");
    if (input.route && input.route !== "informal") await this.limits.require("bank_contracts");
    const { reminders } = await this.settings.get();
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      const was = termsOf(o);
      const lc = input.route === "letter_of_credit";
      const t = {
        route: input.route,
        balanceWhen: input.balanceWhen ?? was.balanceWhen ?? (input.route === "informal" ? (balanceWhenOf(o.balanceTerms) ?? "before_shipment") : null),
        lcTerms: lc ? (input.lcTerms ?? was.lcTerms ?? "at_sight") : (input.lcTerms ?? was.lcTerms),
        lcDays: input.lcDays ?? was.lcDays,
      };
      if (lc && t.lcTerms === "deferred" && !t.lcDays) throw new DomainError("Say after how many days the deferred LC pays (counted from the day the documents reach their bank).");
      if (was.route === t.route && was.balanceWhen === t.balanceWhen && was.lcTerms === t.lcTerms && was.lcDays === t.lcDays) return;
      // The balance terms stay on the order as accepted: the papers word the terms from the route itself.
      const terms = { route: t.route, balanceWhen: t.balanceWhen, lcTerms: t.lcTerms, lcDays: t.lcDays };
      await setPaymentTerms(tx, id, terms);
      const plan = await rebuildRoutePlan(tx, o, was, t, reminders);
      await this.log(
        tx,
        user,
        id,
        "route",
        `${o.refNo}: payment route ${t.route ? (routeSummary(t) ?? PAYMENT_ROUTE_SHORT[t.route]) : "cleared"}${plan.was !== plan.now ? " · plan rebuilt" : ""}`,
        { route: routeOf(o), terms: routeSummary(was), plan: plan.was },
        { route: t.route, terms: routeSummary(t), plan: plan.now },
      );
    });
    return this.get(user, id);
  }

  async saveBankContract(user: SessionUser, id: string, input: BankContractInput) {
    await this.must(user, "orders.update", "bank_contracts", "change orders");
    if (input.amount !== null && !input.currency) throw new DomainError("Choose the currency of the amount.");
    if (input.openedOn && input.expiresOn && input.expiresOn < input.openedOn)
      throw new DomainError("The contract cannot expire before it opens.");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      if (routeOf(o) !== "bank_contract" && routeOf(o) !== "letter_of_credit")
        throw new DomainError("Set the payment route to a bank contract or LC first.");
      const data = {
        number: input.number,
        status: input.status,
        customerBank: input.customerBank,
        // Left out by an older form: kept as they are.
        ...(input.customerBankAddress !== undefined ? { customerBankAddress: input.customerBankAddress } : {}),
        ourBank: input.ourBank,
        ...(input.reference !== undefined ? { reference: input.reference } : {}),
        amount: input.amount,
        currency: input.currency,
        openedOn: toDbDateOrNull(input.openedOn),
        latestShipOn: toDbDateOrNull(input.latestShipOn),
        expiresOn: toDbDateOrNull(input.expiresOn),
        note: input.note,
      };
      const before = await tx.orderBankContract.findUnique({ where: { orderId: id } });
      await tx.orderBankContract.upsert({ where: { orderId: id }, create: { orderId: id, ...data }, update: data });
      await this.log(
        tx,
        user,
        id,
        "bank_contract",
        `${o.refNo}: ${routeOf(o) === "letter_of_credit" ? "LC" : "bank contract"} ${before ? "changed" : "added"}`,
        before ?? undefined,
        input,
      );
    });
    return this.get(user, id);
  }

  /** The day we ordered from the supplier and their order number; only the fields sent change. */
  async setSupplierOrder(user: SessionUser, id: string, input: SupplierOrderInput) {
    await this.must(user, "orders.update", null, "change orders");
    if (input.supplierOrderedOn && input.supplierOrderedOn > this.clock.today())
      throw new DomainError("The purchase order date cannot be in the future.");
    const event = await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      const was = { supplierOrderedOn: fromDbDateOrNull(o.supplierOrderedOn), supplierOrderNo: o.supplierOrderNo };
      const data: Prisma.OrderUncheckedUpdateInput = {};
      if (input.supplierOrderedOn !== undefined) data.supplierOrderedOn = toDbDateOrNull(input.supplierOrderedOn);
      if (input.supplierOrderNo !== undefined) data.supplierOrderNo = input.supplierOrderNo;
      if (!Object.keys(data).length) return null;
      await tx.order.update({ where: { id }, data });
      const ordered = input.supplierOrderedOn !== undefined ? input.supplierOrderedOn : was.supplierOrderedOn;
      // Ordered: each supplier gets the payment plan (advance when we order, balance on the ready date), and what
      // was agreed with it is its offer's, kept on its purchase order from now on (design "terms that travel").
      if (input.supplierOrderedOn) {
        await seedSupplierPlans(tx, id, (await this.settings.get()).sales.supplierAdvancePercent);
        for (const po of await tx.purchaseOrder.findMany({ where: { orderId: id, termsCopied: false }, select: { id: true, supplierId: true } }))
          await tx.purchaseOrder.update({ where: { id: po.id }, data: copyOfOffer(await this.offerOf(tx, id, po.supplierId)) });
      }
      const parts = [
        input.supplierOrderedOn !== undefined
          ? input.supplierOrderedOn
            ? `ordered from the supplier on ${input.supplierOrderedOn}`
            : "purchase order date cleared"
          : null,
        input.supplierOrderNo !== undefined && input.supplierOrderNo !== was.supplierOrderNo
          ? input.supplierOrderNo
            ? `their order no. ${input.supplierOrderNo}`
            : "their order no. cleared"
          : null,
      ].filter(Boolean);
      await this.log(tx, user, id, "supplier_order", `${o.refNo}: ${parts.join(", ") || "purchase order saved"}`, was, input);
      // Ordered from the supplier: the order is in production.
      return input.supplierOrderedOn && ordered ? this.orders.followFlow(tx, user, id, "in_production", "ordered from the supplier") : null;
    });
    await this.orders.announce(event);
    return this.get(user, id);
  }

  /* ---------------------------------------------------------------- purchase orders */

  /**
   * The order's purchase orders (one per supplier on its lines, PO-2026-0044), each with its lines' total at the
   * supplier's prices, the ready date, whether it was sent (or, before the step, the order's supplier date), and
   * whether the customer's deposit is verified: recorded payments of kind deposit covering the deposit asked.
   */
  async purchaseOrders(user: SessionUser, id: string) {
    const o = await this.prisma.db.order.findFirst({
      where: { id, ...orderAccess(user) },
      select: {
        id: true,
        refNo: true,
        currency: true,
        supplierOrderedOn: true,
        supplierOrderNo: true,
        purchaseOrders: {
          orderBy: { number: "asc" },
          select: {
            id: true,
            number: true,
            sentOn: true,
            sentEarlyReason: true,
            supplierRef: true,
            supplier: { select: { id: true, name: true } },
            sentBy: { select: { id: true, name: true } },
            ...poTermsSelect,
          },
        },
        lines: {
          select: {
            supplierId: true,
            quantity: true,
            supplierUnitPrice: true,
            supplierCurrency: true,
            // The offer each line was bought on: the purchase order says which offer it was made from, and what it said.
            quoteLine: { select: { supplierQuoteLine: { select: { supplierQuote: { select: offerTermsSelect } } } } },
          },
        },
        ...readySelect,
      },
    });
    if (!o) throw new NotFoundError("Order");
    const seeCosts = can(user, "sourcing.manage");
    const ready = new Map(readyByOf(o).map((r) => [r.supplierId, r.readyOn] as const));
    const deposit = await this.depositState(this.prisma.db, id);
    // When each supplier's advance was paid in full (its plan's parts due when we order): the ready date counts from it.
    const s = await this.settings.get();
    const plans = await supplierPlansOf(this.prisma.db, id, s.sales.supplierAdvancePercent, this.clock.today(), s.reminders.dueSoonDays, fxOf(s, await this.limits.allows("expenses")));
    const paymentIds = plans.flatMap((pl) => pl.rows.flatMap((r) => r.payments.map((x) => x.id)));
    const paidDays = new Map(
      (paymentIds.length ? await this.prisma.db.allocation.findMany({ where: { id: { in: paymentIds } }, select: { id: true, on: true } }) : []).map((a) => [a.id, a.on] as const),
    );
    const changes = await this.prisma.db.auditLog.findMany({
      where: { entityType: "order", entityId: id, summary: { contains: SUPPLIER_TERMS_CHANGED } },
      select: { summary: true },
    });
    return {
      deposit,
      items: o.purchaseOrders.map((p) => {
        const lines = o.lines.filter((l) => l.supplierId === p.supplier.id);
        const totalMinor = lines.reduce((t, l) => t + Math.round(decimalToMinor(l.supplierUnitPrice ?? 0) * Number(l.quantity)), 0);
        const sentOn = p.sentOn ? fromDbDate(p.sentOn) : o.supplierOrderedOn ? fromDbDate(o.supplierOrderedOn) : null;
        const offer = lines.map((l) => l.quoteLine?.supplierQuoteLine?.supplierQuote).find((q) => !!q) ?? null;
        const agreed = supplierAgreed(p, offer);
        const plan = plans.find((pl) => pl.supplier.id === p.supplier.id);
        return {
          id: p.id,
          number: p.number,
          supplier: p.supplier,
          /** The supplier's offer its lines were bought on (design "terms that travel": made from their offer). */
          offer: offer && { id: offer.id, reference: offer.reference, receivedOn: fromDbDate(offer.receivedOn), basis: offer.basis, basisPlace: offer.basisPlace },
          /** Agreed with the supplier: its own copy once sent, else its offer's (design "terms that travel", step 3b). */
          agreed: {
            ...agreed,
            /** The ready date worked out from the lead time (the supplier's own date, when it gives one, is on Production). */
            readyBy: readyFromLead(agreed, sentOn, plan ? advancePaidOn(plan.rows, paidDays) : null),
            changes: changes.filter((c) => c.summary?.startsWith(`${p.number}: `)).length,
          },
          lines: lines.length,
          currency: lines.find((l) => l.supplierCurrency)?.supplierCurrency ?? null,
          total: seeCosts ? fromMinor(totalMinor) : null,
          readyOn: ready.get(p.supplier.id) ?? null,
          sentOn,
          sentBy: p.sentBy,
          supplierRef: p.supplierRef ?? (sentOn ? o.supplierOrderNo : null),
          sentEarlyReason: p.sentEarlyReason,
        };
      }),
    };
  }

  /** The offer a supplier's lines on this order were bought on (null: none of them came from an offer). */
  private async offerOf(tx: Tx | PrismaService["db"], orderId: string, supplierId: string): Promise<OfferTermsRow | null> {
    const line = await tx.orderLine.findFirst({
      where: { orderId, supplierId: supplierId, quoteLine: { supplierQuoteLine: { isNot: null } } },
      orderBy: { sortOrder: "asc" },
      select: { quoteLine: { select: { supplierQuoteLine: { select: { supplierQuote: { select: offerTermsSelect } } } } } },
    });
    return line?.quoteLine?.supplierQuoteLine?.supplierQuote ?? null;
  }

  /**
   * Changing what was agreed with a supplier (design "terms that travel", step 3b): its delivery basis and place,
   * the lead time, the payment's note, the warranty, the minimum order and our notes (the payment's parts are its
   * plan's). A purchase order not sent yet takes its offer's first. Once sent, a change that leaves it other than
   * the offer said asks why; it is kept in the order's history.
   */
  async setSupplierTerms(user: SessionUser, id: string, poId: string, input: SupplierTermsInput) {
    await this.must(user, "orders.update", null, "change orders");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      if (o.status !== "open") throw new DomainError("This order is not open.");
      const po = await tx.purchaseOrder.findFirst({
        where: { id: poId, orderId: id },
        select: { id: true, number: true, sentOn: true, supplierId: true, supplier: { select: { name: true } }, ...poTermsSelect },
      });
      if (!po) throw new NotFoundError("Purchase order");
      const offer = await this.offerOf(tx, id, po.supplierId);
      const was = supplierAgreed(po, offer);
      const keep = <T>(v: T | undefined, old: T) => (v === undefined ? old : v);
      const next = {
        basis: keep(input.basis, was.basis),
        basisPlace: keep(input.basisPlace, was.basisPlace),
        leadDays: keep(input.leadDays, was.leadDays),
        leadFrom: keep(input.leadFrom, was.leadFrom),
        warrantyMonths: keep(input.warrantyMonths, was.warrantyMonths),
        warrantyFrom: keep(input.warrantyFrom, was.warrantyFrom),
        warranty: keep(input.warranty, was.warranty),
        paymentNote: keep(input.paymentNote, was.paymentNote),
        moq: keep(input.moq, was.moq),
        notes: keep(input.notes, was.notes),
      };
      const leadFrom = next.leadDays === null ? null : (next.leadFrom ?? "after_payment");
      const warrantyFrom = next.warrantyMonths === null ? null : (next.warrantyFrom ?? "shipment");
      const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) || (typeof a === "string" && typeof b === "string" && a.trim() === b.trim());
      const q = was.offered;
      const lead = (d: number | null, f: string | null) => (d === null ? "none" : leadWords(d, f, "supplier"));
      const now: { what: string; fromOffer: boolean }[] = [];
      if (!same(next.basis, was.basis) || !same(next.basisPlace, was.basisPlace))
        now.push({ what: `basis ${[next.basis, next.basisPlace].filter(Boolean).join(" ") || "none"}`, fromOffer: !same(next.basis, q.basis) || !same(next.basisPlace, q.basisPlace) });
      if (!same(next.leadDays, was.leadDays) || !same(leadFrom, was.leadFrom))
        now.push({ what: `lead time ${lead(next.leadDays, leadFrom)}`, fromOffer: !same(next.leadDays, q.leadDays) || (next.leadDays !== null && !same(leadFrom, q.leadFrom ?? "after_payment")) });
      if (!same(next.warrantyMonths, was.warrantyMonths) || !same(warrantyFrom, was.warrantyFrom) || !same(next.warranty, was.warranty))
        now.push({
          what: "warranty",
          fromOffer: !same(next.warrantyMonths, q.warrantyMonths) || (next.warrantyMonths !== null && !same(warrantyFrom, q.warrantyFrom ?? "shipment")) || !same(next.warranty, q.warranty),
        });
      if (!same(next.paymentNote, was.paymentNote)) now.push({ what: "payment note", fromOffer: !same(next.paymentNote, q.paymentNote) });
      if (!same(next.moq, was.moq)) now.push({ what: "minimum order", fromOffer: !same(next.moq, q.moq) });
      if (!same(next.notes, was.notes)) now.push({ what: "notes", fromOffer: !!next.notes?.trim() });
      if (!now.length) return;
      const differs = now.filter((c) => c.fromOffer).map((c) => c.what);
      // Sent: the purchase order's own day, or (before it was kept) the day the order went to the supplier.
      const sent = po.sentOn ?? o.supplierOrderedOn;
      const reason = sent && differs.length ? requireReason(input.reason, "supplierTerms", `what was agreed with ${po.supplier.name} changes from their offer`) : input.reason;
      await tx.purchaseOrder.update({
        where: { id: poId },
        data: {
          termsCopied: true,
          basis: next.basis,
          basisPlace: next.basisPlace,
          leadDays: next.leadDays,
          leadFrom,
          warrantyMonths: next.warrantyMonths,
          warrantyFrom,
          warrantyWords: next.warranty,
          paymentNote: next.paymentNote,
          moq: next.moq,
          conditionsNotes: next.notes,
        },
      });
      const snap = (t: { basis: string | null; basisPlace: string | null; leadDays: number | null; leadFrom: string | null; warrantyMonths: number | null; warrantyFrom: string | null; warranty: string | null; paymentNote: string | null; moq: string | null; notes: string | null }) => ({
        basis: [t.basis, t.basisPlace].filter(Boolean).join(" ") || null,
        leadTime: t.leadDays === null ? null : leadWords(t.leadDays, t.leadFrom, "supplier"),
        warranty: warrantyLineOf(t),
        paymentNote: t.paymentNote,
        moq: t.moq,
        notes: t.notes,
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: "flow.supplier_order",
        entityType: "order",
        entityId: id,
        summary: `${po.number}: ${SUPPLIER_TERMS_CHANGED} ${po.supplier.name} changed (${now.map((c) => c.what).join(", ")})`,
        oldValues: { ...snap(was), step: STORED.step.write("supplier") },
        newValues: { ...snap({ ...next, leadFrom, warrantyFrom }), step: STORED.step.write("supplier") },
        reason: reason ?? null,
      });
    });
    return this.purchaseOrders(user, id);
  }

  /** The deposit asked and how much of it the recorded deposit payments cover (verified when they cover it). */
  private async depositState(db: Tx | PrismaService["db"], orderId: string) {
    const [asked, paid] = await Promise.all([
      db.invoice.findFirst({ where: { orderId, part: "deposit" }, select: { amount: true } }),
      db.allocation.findMany({ where: { ...livePart, orderId, kind: "deposit" }, select: { amount: true, bankCharges: true } }),
    ]);
    const askedMinor = asked ? decimalToMinor(asked.amount) : 0;
    const paidMinor = paid.reduce((t, p) => t + decimalToMinor(p.amount) + decimalToMinor(p.bankCharges), 0);
    return { asked: fromMinor(askedMinor), paid: fromMinor(paidMinor), verified: askedMinor === 0 || paidMinor >= askedMinor };
  }

  /**
   * Sends one purchase order: the day, the supplier's number, how. Before the customer's deposit is verified it
   * needs a written reason (decided 12 Nov), kept on the purchase order and in the history. The first one sent
   * is also the order's "ordered from the factory" day (the supplier step, payment plans, in production).
   */
  async sendPurchaseOrder(user: SessionUser, id: string, poId: string, input: SendPurchaseOrderInput) {
    await this.must(user, "orders.update", null, "change orders");
    if (input.sentOn > this.clock.today()) throw new DomainError("The day it was sent cannot be in the future.");
    const first = await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      const po = await tx.purchaseOrder.findFirst({ where: { id: poId, orderId: id }, include: { supplier: { select: { name: true } } } });
      if (!po) throw new NotFoundError("Purchase order");
      const deposit = await this.depositState(tx, id);
      const reason = input.reason?.trim() || null;
      if (!deposit.verified && !reason)
        throw new DomainError("The customer's deposit is not verified yet: write why the purchase order goes now.");
      await tx.purchaseOrder.update({
        where: { id: poId },
        data: {
          sentOn: toDbDate(input.sentOn),
          sentById: user.id,
          supplierRef: input.supplierRef?.trim() || po.supplierRef,
          sentEarlyReason: deposit.verified ? null : reason,
          // Sent: what was agreed with the supplier is its offer's, kept on the purchase order from now on.
          ...(po.termsCopied ? {} : copyOfOffer(await this.offerOf(tx, id, po.supplierId))),
        },
      });
      await this.log(
        tx,
        user,
        id,
        "purchase_order",
        `${po.number} sent to ${po.supplier.name}${input.how ? ` (${input.how})` : ""}${deposit.verified ? "" : `, before the deposit was verified: ${reason}`}`,
        { sentOn: po.sentOn, supplierRef: po.supplierRef },
        input,
      );
      return !o.supplierOrderedOn;
    });
    if (first) await this.setSupplierOrder(user, id, { supplierOrderedOn: input.sentOn, ...(input.supplierRef ? { supplierOrderNo: input.supplierRef } : {}) });
    await this.orders.announce({ type: "purchaseOrder.sent", orderId: id, purchaseOrderId: poId, actorId: user.id });
    return this.purchaseOrders(user, id);
  }

  /* ---------------------------------------------------------------- lists */

  /** Keeps rows sent with their id (changed), adds the rest, removes the ones not sent. */
  private async replaceList<I extends { id: string | null }, D>(
    _tx: Tx,
    existingIds: string[],
    items: I[],
    data: (item: I, index: number) => D,
    ops: {
      remove: (ids: string[]) => Promise<unknown>;
      update: (id: string, d: D) => Promise<unknown>;
      create: (d: D) => Promise<unknown>;
    },
    what: string,
  ) {
    for (const item of items)
      if (item.id && !existingIds.includes(item.id))
        throw new DomainError(`That ${what} is not on this order any more. Reload and try again.`);
    const keep = new Set(items.map((i) => i.id).filter(Boolean) as string[]);
    const gone = existingIds.filter((x) => !keep.has(x));
    if (gone.length) await ops.remove(gone);
    for (const [i, item] of items.entries()) {
      if (item.id) await ops.update(item.id, data(item, i));
      else await ops.create(data(item, i));
    }
  }

  /* ---------------------------------------------------------------- shipping */

  /**
   * The order's checks: what looks out of order in a save. A screen that can ask (`ask`) gets 409 "confirm"
   * with what was seen; sent again with `confirm` and why, it is saved and the history keeps the exception.
   * Returns the words for the history (" (went ahead: …)"), empty when nothing was out of order.
   */
  private checked(seen: string[], input: { ask?: boolean; confirm?: boolean; reason?: string }): string {
    if (!seen.length || (!input.ask && !input.confirm)) return "";
    if (!input.confirm) throw new GateError(seen.join(" "), "confirm");
    if (!input.reason?.trim()) throw new DomainError("Say why it is saved anyway.");
    return ` (went ahead: ${seen.join(" ")} Why: ${input.reason.trim()})`;
  }

  /** A shipment's dates against each other and the order's ship-by date. */
  private shipmentSeen(
    next: { departedOn?: string | null; arrivedOn?: string | null; clearedOn?: string | null },
    shipBy: string | null,
    changed: { departedOn: boolean; arrivedOn: boolean; clearedOn?: boolean },
  ): string[] {
    const seen: string[] = [];
    if ((changed.arrivedOn || changed.departedOn) && next.arrivedOn && next.departedOn && next.arrivedOn < next.departedOn)
      seen.push(`It arrived on ${next.arrivedOn}, before it sailed on ${next.departedOn}.`);
    // Customs clear goods that have come in (review 24 Nov: cleared before it arrived, and before it sailed, was kept).
    const came = next.arrivedOn ?? next.departedOn;
    if ((changed.clearedOn || changed.arrivedOn || changed.departedOn) && next.clearedOn && came && next.clearedOn < came)
      seen.push(`Customs cleared it on ${next.clearedOn}, before it ${next.arrivedOn ? "arrived" : "sailed"} on ${came}.`);
    if (changed.departedOn && next.departedOn && shipBy && next.departedOn > shipBy) {
      const days = daysBetween(shipBy, next.departedOn);
      seen.push(`It sails ${days} day${days === 1 ? "" : "s"} after the ship-by date (${shipBy}).`);
    }
    return seen;
  }

  /** A shipment's days that record what happened (loaded, left, arrived, cleared) are not in the future; ETD and ETA are plans. */
  private happened(input: { loadedOn?: string | null; departedOn?: string | null; arrivedOn?: string | null; clearedOn?: string | null }) {
    const today = this.clock.today();
    for (const k of ["loadedOn", "departedOn", "arrivedOn", "clearedOn"] as const)
      if (input[k] && input[k]! > today) throw new DomainError("A date that has happened cannot be in the future: use ETD or ETA for a plan.");
  }

  async addShipment(user: SessionUser, id: string, input: ShipmentInput) {
    await this.must(user, "shipping.manage", "shipping", "manage shipping");
    this.happened(input);
    const event = await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      // Ports not sent: from the order's terms (E/F terms load at the Incoterm place, C/D terms discharge there).
      const ports = portsOf(o);
      const order = await tx.order.findUniqueOrThrow({ where: { id }, select: { shipBy: true } });
      const went = this.checked(this.shipmentSeen(input, fromDbDateOrNull(order.shipBy), { departedOn: !!input.departedOn, arrivedOn: !!input.arrivedOn, clearedOn: !!input.clearedOn }), input);
      const s = await tx.shipment.create({
        data: {
          orderId: id,
          ...this.shipmentData(input),
          portOfLoading: input.portOfLoading === undefined ? ports.portOfLoading : input.portOfLoading,
          portOfDischarge: input.portOfDischarge === undefined ? ports.portOfDischarge : input.portOfDischarge,
        },
      });
      await this.log(
        tx,
        user,
        id,
        "shipment",
        `${o.refNo}: shipment added (${input.mode}${input.blNo ? `, B/L ${input.blNo}` : ""})${went}`,
        undefined,
        { shipmentId: s.id, ...input },
      );
      await this.shipmentCosts.sync(tx, user, o);
      return this.shipped(tx, user, id, s.id, input.status, input.departedOn);
    });
    await this.orders.announce(event);
    return this.get(user, id);
  }

  async updateShipment(user: SessionUser, shipmentId: string, input: ShipmentUpdateInput) {
    this.happened(input);
    await this.must(user, "shipping.manage", "shipping", "manage shipping");
    const orderId = await this.orderOf("shipment", shipmentId);
    const event = await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, orderId);
      const before = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId } });
      const next = { etd: fromDbDateOrNull(before.etd), eta: fromDbDateOrNull(before.eta), ...input };
      if (next.etd && next.eta && next.eta < next.etd)
        throw new DomainError("The arrival date (ETA) cannot be before the departure date (ETD).");
      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { shipBy: true } });
      const was = { departedOn: fromDbDateOrNull(before.departedOn), arrivedOn: fromDbDateOrNull(before.arrivedOn), clearedOn: fromDbDateOrNull(before.clearedOn) };
      const went = this.checked(
        this.shipmentSeen({ ...was, ...input }, fromDbDateOrNull(order.shipBy), {
          departedOn: input.departedOn !== undefined && input.departedOn !== was.departedOn,
          arrivedOn: input.arrivedOn !== undefined && input.arrivedOn !== was.arrivedOn,
          clearedOn: input.clearedOn !== undefined && input.clearedOn !== was.clearedOn,
        }),
        input,
      );
      await tx.shipment.update({ where: { id: shipmentId }, data: this.shipmentData(input) });
      await this.log(
        tx,
        user,
        orderId,
        "shipment",
        `${o.refNo}: shipment changed${input.status ? ` (${input.status})` : ""}${went}`,
        { status: before.status, blNo: before.blNo },
        input,
      );
      await this.shipmentCosts.sync(tx, user, o);
      return this.shipped(
        tx,
        user,
        orderId,
        shipmentId,
        input.status ?? before.status,
        input.departedOn !== undefined ? input.departedOn : fromDbDateOrNull(before.departedOn),
      );
    });
    await this.orders.announce(event);
    return this.get(user, orderId);
  }

  async removeShipment(user: SessionUser, shipmentId: string) {
    await this.must(user, "shipping.manage", "shipping", "manage shipping");
    const orderId = await this.orderOf("shipment", shipmentId);
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, orderId);
      const before = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId } });
      await tx.shipment.delete({ where: { id: shipmentId } });
      await this.log(
        tx,
        user,
        orderId,
        "shipment",
        `${o.refNo}: shipment removed${before.blNo ? ` (B/L ${before.blNo})` : ""}`,
        before,
        undefined,
      );
      await this.shipmentCosts.sync(tx, user, o);
    });
    return this.get(user, orderId);
  }

  /**
   * A shipment that has left moves the order to Shipped (nothing is copied: the date and B/L stay on the
   * shipment). Left without a date while no shipment of the order has one: it left today.
   */
  private async shipped(
    tx: Tx,
    user: SessionUser,
    orderId: string,
    shipmentId: string,
    status: ShipmentStatus,
    departedOn: string | null | undefined,
  ): Promise<DomainEvent | null> {
    if (!shipmentLeft(status)) return null;
    if (!departedOn && !(await tx.shipment.findFirst({ where: { orderId, departedOn: { not: null } }, select: { id: true } })))
      await tx.shipment.update({ where: { id: shipmentId }, data: { departedOn: toDbDate(this.clock.today()) } });
    return this.orders.followFlow(tx, user, orderId, "shipped", "a shipment left");
  }

  private shipmentData(input: Partial<ShipmentInput>) {
    const d: Prisma.ShipmentUncheckedUpdateInput = {};
    for (const k of [
      "mode",
      "status",
      "forwarder",
      "bookingNo",
      "blNo",
      "vessel",
      "portOfLoading",
      "portOfDischarge",
      "containerNo",
      "containerType",
      "sealNo",
      "vgmKg",
      "note",
      "forwarderContact",
      "forwarderPhone",
      "customsBroker",
      "trackingNo",
      "freightAmount",
      "freightCurrency",
      "insurer",
      "insurancePolicyNo",
      "freightTerms",
      "insuredValue",
      "insurancePremium",
      "insuranceCurrency",
      "customsDeclarationNo",
    ] as const) {
      if (input[k] !== undefined) (d as Record<string, unknown>)[k] = input[k];
    }
    for (const k of ["loadedOn", "etd", "eta", "departedOn", "arrivedOn", "clearedOn"] as const) if (input[k] !== undefined) d[k] = toDbDateOrNull(input[k]);
    return d as Prisma.ShipmentUncheckedCreateWithoutOrderInput;
  }

  /** The order a flow row belongs to (row-level security keeps it to this company); access is checked on the order. */
  private async orderOf(table: "shipment" | "orderDocument" | "orderClaim", rowId: string) {
    const r =
      table === "shipment"
        ? await this.prisma.db.shipment.findUnique({ where: { id: rowId }, select: { orderId: true } })
        : table === "orderDocument"
          ? await this.prisma.db.orderDocument.findUnique({ where: { id: rowId }, select: { orderId: true } })
          : await this.prisma.db.orderClaim.findUnique({ where: { id: rowId }, select: { orderId: true } });
    if (!r) throw new NotFoundError(table === "shipment" ? "Shipment" : table === "orderDocument" ? "Document" : "Claim");
    return r.orderId;
  }

  /* ---------------------------------------------------------------- documents and the bank chain */

  private async checkDocumentLinks(
    tx: Tx,
    order: { id: string; inquiryId: string },
    shipmentId: string | null | undefined,
    attachmentId: string | null | undefined,
  ) {
    if (shipmentId && !(await tx.shipment.findFirst({ where: { id: shipmentId, orderId: order.id } })))
      throw new DomainError("That shipment is not on this order.");
    if (attachmentId) {
      const a = await tx.attachment.findFirst({ where: { id: attachmentId, inquiryId: order.inquiryId, deletedAt: null } });
      if (!a) throw new DomainError("That file is not on this deal. Upload it to the deal's files first.");
      if (a.supplierQuoteId) throw new DomainError("That file is a supplier offer's evidence; upload the document itself.");
    }
  }

  /**
   * A B/L or AWB row prints its shipment's number (that row's shipment, else Shipment 1): a number sent
   * with it is saved on the shipment when that has none yet; another number is changed on the shipment.
   * The row itself keeps none.
   */
  private async blOnShipment(
    tx: Tx,
    o: Awaited<ReturnType<FlowService["lockOrder"]>>,
    kind: OrderDocumentKind,
    shipmentId: string | null,
    number: string | null | undefined,
  ) {
    if ((kind !== "bill_of_lading" && kind !== "airway_bill") || !number) return;
    const s = shipmentId
      ? await tx.shipment.findFirstOrThrow({ where: { id: shipmentId, orderId: o.id } })
      : await tx.shipment.findFirst({ where: { orderId: o.id }, orderBy: SHIPMENT_ORDER });
    if (s?.blNo === number) return;
    if (s?.blNo)
      throw new DomainError(
        `The ${kind === "airway_bill" ? "AWB" : "B/L"} number is the shipment's (${s.blNo}): change it on the shipment, and this document prints it.`,
      );
    if (s) await tx.shipment.update({ where: { id: s.id }, data: { blNo: number } });
    else await onPrimaryShipment(tx, o, { blNo: number });
  }

  async addDocument(user: SessionUser, id: string, input: OrderDocumentInput) {
    await this.must(user, "documents.manage", "bank_documents", "manage the documents");
    if (appMakesDocument(input.kind)) throw new DomainError(madeByTheApp(input.kind));
    if (input.kind === "other" && !input.title) throw new DomainError("Say what the document is.");
    if (input.status === "elsewhere" && !input.keptWhere) throw new DomainError("Say where it is kept, so anyone can find it.");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      await this.checkDocumentLinks(tx, o, input.shipmentId, input.attachmentId);
      const bl = input.kind === "bill_of_lading" || input.kind === "airway_bill";
      await this.blOnShipment(tx, o, input.kind, input.shipmentId ?? null, input.number);
      await addDocument(tx, {
          orderId: id,
          kind: input.kind,
          title: input.title,
          number: bl ? null : input.number,
          issuedOn: toDbDateOrNull(input.issuedOn),
          status: input.status,
          shipmentId: input.shipmentId,
          attachmentId: input.attachmentId,
          note: input.note,
          keptWhere: input.status === "elsewhere" ? input.keptWhere : null,
      });
      await this.log(
        tx,
        user,
        id,
        "document",
        `${o.refNo}: ${ORDER_DOCUMENT_LABEL[input.kind]} recorded (${input.status})`,
        undefined,
        input,
      );
    });
    return this.get(user, id);
  }

  async updateDocument(user: SessionUser, docId: string, input: OrderDocumentUpdateInput) {
    await this.must(user, "documents.manage", "bank_documents", "manage the documents");
    const orderId = await this.orderOf("orderDocument", docId);
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, orderId);
      await this.checkDocumentLinks(tx, o, input.shipmentId, input.attachmentId);
      const before = await tx.orderDocument.findUniqueOrThrow({ where: { id: docId } });
      // The app's own papers: their number and state are the paper's; only a file (a signed copy) or a note is added.
      if (
        appMakesDocument(before.kind) &&
        ((input.number !== undefined && input.number !== before.number) ||
          (input.status !== undefined && input.status !== before.status) ||
          (input.title !== undefined && input.title !== before.title) ||
          (input.issuedOn !== undefined && input.issuedOn !== fromDbDateOrNull(before.issuedOn)) ||
          (input.keptWhere !== undefined && input.keptWhere !== before.keptWhere))
      )
        throw new DomainError(madeByTheApp(before.kind));
      const status = input.status ?? before.status;
      if (status === "elsewhere" && !(input.keptWhere !== undefined ? input.keptWhere : before.keptWhere))
        throw new DomainError("Say where it is kept, so anyone can find it.");
      const data: Prisma.OrderDocumentUncheckedUpdateInput = {};
      for (const k of ["title", "number", "status", "shipmentId", "attachmentId", "note", "keptWhere"] as const)
        if (input[k] !== undefined) (data as Record<string, unknown>)[k] = input[k];
      if (before.kind === "bill_of_lading" || before.kind === "airway_bill") {
        await this.blOnShipment(tx, o, before.kind, input.shipmentId !== undefined ? input.shipmentId : before.shipmentId, input.number);
        data.number = null;
      }
      if (input.issuedOn !== undefined) data.issuedOn = toDbDateOrNull(input.issuedOn);
      await changeDocument(tx, docId, data);
      await this.log(
        tx,
        user,
        orderId,
        "document",
        `${o.refNo}: ${ORDER_DOCUMENT_LABEL[before.kind]} changed${input.status ? ` (${input.status})` : ""}`,
        { status: before.status, number: before.number },
        input,
      );
    });
    return this.get(user, orderId);
  }

  async removeDocument(user: SessionUser, docId: string) {
    await this.must(user, "documents.manage", "bank_documents", "manage the documents");
    const orderId = await this.orderOf("orderDocument", docId);
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, orderId);
      const before = await tx.orderDocument.findUniqueOrThrow({ where: { id: docId } });
      await removeDocument(tx, docId);
      await this.log(tx, user, orderId, "document", `${o.refNo}: ${ORDER_DOCUMENT_LABEL[before.kind]} removed`, before, undefined);
    });
    return this.get(user, orderId);
  }

  async setBankStep(user: SessionUser, id: string, step: BankStepKind, input: BankStepInput) {
    await this.must(user, "documents.manage", "bank_documents", "manage the documents");
    if (input.doneOn > this.clock.today()) throw new DomainError("The date cannot be in the future.");
    // The last step is the payment itself: one entry, not two.
    if (step === "bank_paid_us") throw new DomainError("Record the payment for “Money reached us”: recording it ticks the step.");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      if (!bankStepsFor(routeOf(o)).includes(step)) throw new DomainError("That step is not part of this order's payment route.");
      const data = { doneOn: toDbDate(input.doneOn), courier: input.courier, reference: input.reference, note: input.note };
      await tx.orderBankStep.upsert({
        where: { orderId_step: { orderId: id, step } },
        create: { orderId: id, step, ...data },
        update: data,
      });
      await this.log(
        tx,
        user,
        id,
        "bank_step",
        `${o.refNo}: ${BANK_STEP_LABEL[step]} (${input.doneOn}${input.reference ? `, ${input.reference}` : ""})`,
        undefined,
        { step, ...input },
      );
    });
    return this.get(user, id);
  }

  async clearBankStep(user: SessionUser, id: string, step: BankStepKind) {
    await this.must(user, "documents.manage", "bank_documents", "manage the documents");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      const row = await tx.orderBankStep.findFirst({ where: { orderId: id, step } });
      if (row?.allocationId) throw new DomainError("This step was ticked by a payment. Remove the payment to undo it.");
      const n = await tx.orderBankStep.deleteMany({ where: { orderId: id, step } });
      if (n.count) await this.log(tx, user, id, "bank_step", `${o.refNo}: ${BANK_STEP_LABEL[step]} undone`, { step }, undefined);
    });
    return this.get(user, id);
  }

  /* ---------------------------------------------------------------- delivery, SAT, claims */

  /** The order's delivery row: made with the first thing recorded, then changed (order_deliveries, owned here). */
  private async setDelivery(tx: Tx, orderId: string, data: Prisma.OrderDeliveryUncheckedUpdateInput) {
    await tx.orderDelivery.upsert({
      where: { orderId },
      create: { ...(data as Prisma.OrderDeliveryUncheckedCreateInput), orderId },
      update: data,
    });
  }

  /** A delivery day against the shipments: still on the way, or before the last one arrived (asked first). */
  private async deliverySeen(tx: Tx, orderId: string, deliveredOn: string | null): Promise<string[]> {
    if (!deliveredOn) return [];
    const ships = await tx.shipment.findMany({ where: { orderId }, select: { arrivedOn: true, departedOn: true, eta: true } });
    const arrived = ships.map((x) => fromDbDateOrNull(x.arrivedOn)).filter((x): x is string => !!x).sort();
    if (ships.length && arrived.length < ships.length) {
      const eta = ships.map((x) => fromDbDateOrNull(x.eta)).filter((x): x is string => !!x).sort().at(-1);
      return [`Delivered on ${deliveredOn}, but the shipment has not arrived yet${eta ? ` (expected ${eta})` : ""}.`];
    }
    if (arrived.length && deliveredOn < arrived.at(-1)!) return [`Delivered on ${deliveredOn}, before the shipment arrived on ${arrived.at(-1)}.`];
    return [];
  }

  async saveDelivery(user: SessionUser, id: string, input: DeliveryInput) {
    await this.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    const today = this.clock.today();
    if ((input.deliveredOn && input.deliveredOn > today) || (input.satDoneOn && input.satDoneOn > today))
      throw new DomainError("A date that has happened cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      if (input.satEngineerId && !(await tx.user.findFirst({ where: { id: input.satEngineerId, isActive: true } })))
        throw new DomainError("Choose an active person as the engineer.");
      const was = await tx.orderDelivery.findUnique({ where: { orderId: id } });
      const delivered = input.deliveredOn !== undefined ? input.deliveredOn : fromDbDateOrNull(was?.deliveredOn);
      const satDone = input.satDoneOn !== undefined ? input.satDoneOn : fromDbDateOrNull(was?.satDoneOn);
      if (satDone && !delivered) throw new DomainError("Record the delivery before signing off the SAT.");
      // Delivered while the goods are, by the shipments, still on the way (or before they arrived): ask first.
      const went = this.checked(
        await this.deliverySeen(tx, id, input.deliveredOn && input.deliveredOn !== fromDbDateOrNull(was?.deliveredOn) ? input.deliveredOn : null),
        input,
      );
      if (satDone && delivered && satDone < delivered) throw new DomainError("The SAT cannot be signed off before the delivery.");
      if (satDone && input.satDoneOn) {
        const failed = await tx.satCheck.count({ where: { orderId: id, result: { in: ["fail", "pending"] } } });
        if (failed) throw new DomainError("Every SAT point must pass (or be N/A) before signing off.");
      }
      const data: Prisma.OrderDeliveryUncheckedUpdateInput = {};
      if (input.deliveredOn !== undefined) data.deliveredOn = toDbDateOrNull(input.deliveredOn);
      if (input.deliveryNote !== undefined) data.note = input.deliveryNote;
      if (input.deliveryReceivedBy !== undefined) data.receivedBy = input.deliveryReceivedBy;
      if (input.satEngineerId !== undefined) data.satEngineerId = input.satEngineerId;
      if (input.satPlannedOn !== undefined) data.satPlannedOn = toDbDateOrNull(input.satPlannedOn);
      if (input.satDoneOn !== undefined) data.satDoneOn = toDbDateOrNull(input.satDoneOn);
      if (input.satSignedBy !== undefined) data.satSignedBy = input.satSignedBy;
      if (input.installedOn !== undefined) data.installedOn = toDbDateOrNull(input.installedOn);
      if (input.warrantyMonths !== undefined) data.warrantyMonths = input.warrantyMonths;
      await this.setDelivery(tx, id, data);
      const what = input.satDoneOn
        ? "SAT signed off"
        : input.deliveredOn
          ? `delivered on ${input.deliveredOn}`
          : "delivery and SAT details changed";
      await this.log(
        tx,
        user,
        id,
        "delivery",
        `${o.refNo}: ${what}${went}`,
        { deliveredOn: fromDbDateOrNull(was?.deliveredOn), satDoneOn: fromDbDateOrNull(was?.satDoneOn) },
        input,
      );
    });
    return this.get(user, id);
  }

  async saveSat(user: SessionUser, id: string, input: SatInput) {
    await this.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      const signed = (await tx.orderDelivery.findUnique({ where: { orderId: id }, select: { satDoneOn: true } }))?.satDoneOn;
      if (signed && input.checks.some((c) => c.result === "fail" || c.result === "pending"))
        throw new DomainError("The SAT is signed off. Clear the sign-off date before reopening a point.");
      const existing = await tx.satCheck.findMany({ where: { orderId: id } });
      await this.replaceList(
        tx,
        existing.map((e) => e.id),
        input.checks,
        (c, i) => ({ item: c.item, result: c.result, note: c.note, sortOrder: i }),
        {
          remove: (ids) => tx.satCheck.deleteMany({ where: { id: { in: ids }, orderId: id } }),
          update: (rowId, data) => tx.satCheck.update({ where: { id: rowId }, data }),
          create: (data) => tx.satCheck.create({ data: { ...data, orderId: id } }),
        },
        "SAT point",
      );
      const passed = input.checks.filter((c) => c.result === "pass").length;
      await this.log(tx, user, id, "sat", `${o.refNo}: SAT points saved (${passed} of ${input.checks.length} passed)`, undefined, input);
    });
    return this.get(user, id);
  }

  async addClaim(user: SessionUser, id: string, input: ClaimInput) {
    await this.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    if (input.openedOn && input.openedOn > this.clock.today()) throw new DomainError("The date cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      await tx.orderClaim.create({
        data: {
          orderId: id,
          title: input.title,
          detail: input.detail,
          openedOn: toDbDate(input.openedOn ?? this.clock.today()),
          amount: input.amount ?? null,
          currency: input.amount !== null && input.amount !== undefined ? o.currency : null,
          bearer: STORED.bearer.write(input.bearer ?? null),
        },
      });
      await this.log(tx, user, id, "claim", `${o.refNo}: claim opened: ${input.title}`, undefined, input);
    });
    return this.get(user, id);
  }

  async updateClaim(user: SessionUser, claimId: string, input: ClaimUpdateInput) {
    await this.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    const orderId = await this.orderOf("orderClaim", claimId);
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, orderId);
      const before = await tx.orderClaim.findUniqueOrThrow({ where: { id: claimId } });
      const status = input.status ?? (STORED.claimStatus.read(before.status) as ClaimStatus);
      const closing = (status === "resolved" || status === "rejected") && STORED.claimStatus.read(before.status) !== status;
      const resolution = input.resolution !== undefined ? input.resolution : before.resolution;
      if (closing && !resolution) throw new DomainError("Say how the claim was settled.");
      const resolvedOn =
        input.resolvedOn !== undefined
          ? input.resolvedOn
          : closing
            ? this.clock.today()
            : status === "open" || status === "with_supplier"
              ? null
              : fromDbDateOrNull(before.resolvedOn);
      if (resolvedOn && resolvedOn < fromDbDate(before.openedOn)) throw new DomainError("A claim cannot be settled before it was opened.");
      await tx.orderClaim.update({
        where: { id: claimId },
        data: {
          ...(input.title !== undefined && { title: input.title }),
          ...(input.detail !== undefined && { detail: input.detail }),
          ...(input.amount !== undefined && { amount: input.amount, currency: input.amount === null ? null : (before.currency ?? o.currency) }),
          ...(input.bearer !== undefined && { bearer: STORED.bearer.write(input.bearer) }),
          status: STORED.claimStatus.write(status),
          resolution,
          resolvedOn: toDbDateOrNull(resolvedOn),
        },
      });
      await this.log(
        tx,
        user,
        orderId,
        "claim",
        `${o.refNo}: claim "${before.title}" ${CLAIM_STATUS_LABEL[status].toLowerCase()}`,
        { status: before.status },
        input,
      );
    });
    return this.get(user, orderId);
  }
  /* ---------------------------------------------------------------- one tap */

  /**
   * POST /orders/:id/delivery/all-good — "All delivered OK": every goods line
   * delivered in full and in good condition, and the delivery dated (today
   * unless a day is sent; a date already recorded stays). One history entry.
   */
  async deliveryAllGood(user: SessionUser, id: string, input: DeliveryAllGoodInput) {
    await this.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    const on = input.deliveredOn ?? this.clock.today();
    if (on > this.clock.today()) throw new DomainError("A date that has happened cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      const lines = await tx.orderLine.findMany({ where: { orderId: id, type: "goods" }, select: { id: true, quantity: true } });
      for (const l of lines)
        await tx.orderLine.update({ where: { id: l.id }, data: { deliveredQty: l.quantity, deliveredCondition: "good" } });
      const was = await tx.orderDelivery.findUnique({ where: { orderId: id } });
      const deliveredOn = fromDbDateOrNull(was?.deliveredOn) ?? on;
      // Delivered before the shipment arrived (or while it is still on the way): asked first, as Delivery's own save does.
      const went = this.checked(await this.deliverySeen(tx, id, was ? null : deliveredOn), input);
      await this.setDelivery(tx, id, { deliveredOn: toDbDate(deliveredOn) });
      await this.log(
        tx,
        user,
        id,
        "delivery",
        `${o.refNo}: all delivered in good condition on ${deliveredOn} (${lines.length} item${lines.length === 1 ? "" : "s"})${went}`,
        { deliveredOn: fromDbDateOrNull(was?.deliveredOn) },
        { deliveredOn, condition: "good", lines: lines.length, allGood: true },
      );
    });
    return this.get(user, id);
  }

  /**
   * POST /orders/:id/sat/all-passed — "All passed": every SAT point not marked
   * N/A passes (none yet: the usual points, passed) and the SAT is signed off
   * (today unless a day is sent) by the person named. Needs the delivery.
   */
  async satAllPassed(user: SessionUser, id: string, input: SatAllPassedInput) {
    await this.must(user, "delivery.manage", "delivery_sat", "manage delivery and SAT");
    const on = input.satDoneOn ?? this.clock.today();
    if (on > this.clock.today()) throw new DomainError("A date that has happened cannot be in the future.");
    await this.prisma.tx(async (tx) => {
      const o = await this.lockOrder(tx, user, id);
      const was = await tx.orderDelivery.findUnique({ where: { orderId: id } });
      const delivered = fromDbDateOrNull(was?.deliveredOn);
      if (!delivered) throw new DomainError("Record the delivery before signing off the SAT.");
      if (on < delivered) throw new DomainError("The SAT cannot be signed off before the delivery.");
      const checks = await tx.satCheck.findMany({ where: { orderId: id } });
      if (checks.length)
        await tx.satCheck.updateMany({ where: { orderId: id, result: { in: ["pending", "fail"] } }, data: { result: "pass" } });
      else
        await tx.satCheck.createMany({
          data: DEFAULT_SAT_CHECKS.map((item, i) => ({ orderId: id, item, result: "pass" as const, sortOrder: i })),
        });
      const signedBy = input.satSignedBy !== undefined ? input.satSignedBy : (was?.satSignedBy ?? null);
      await this.setDelivery(tx, id, { satDoneOn: toDbDate(on), satSignedBy: signedBy });
      const points = checks.length || DEFAULT_SAT_CHECKS.length;
      await this.log(
        tx,
        user,
        id,
        "sat",
        `${o.refNo}: SAT all passed (${points} point${points === 1 ? "" : "s"}), signed off on ${on}${signedBy ? ` by ${signedBy}` : ""}`,
        { satDoneOn: fromDbDateOrNull(was?.satDoneOn), satSignedBy: was?.satSignedBy ?? null },
        { satDoneOn: on, satSignedBy: signedBy, allPassed: true },
      );
    });
    return this.get(user, id);
  }

  /* ---------------------------------------------------------------- what the light rows fill in */

  /**
   * GET /orders/:id/defaults — what a step's row can fill in for the person
   * from earlier orders and the quote: the forwarder of the last order on the
   * same route (same ports, else the same supplier), the banks of this
   * customer's last LC or bank contract, the lead time of the accepted quote
   * (and the ready date it gives) and the supplier's price basis. Only orders
   * the person may see are looked at; nothing is saved.
   */
  async defaults(user: SessionUser, id: string) {
    const o = await this.prisma.db.order.findFirst({
      where: { id, ...orderAccess(user) },
      select: {
        id: true,
        customerId: true,
        incoterm: true,
        incotermPlace: true,
        portOfDischarge: true,
        shipBy: true,
        inquiry: { select: { requiredBy: true, refNo: true } },
        supplierOrderedOn: true,
        revisionId: true,
        shipments: { orderBy: SHIPMENT_ORDER, take: 1, select: { portOfLoading: true, portOfDischarge: true } },
        lines: { where: { supplierId: { not: null } }, select: { supplierId: true } },
      },
    });
    if (!o) throw new NotFoundError("Order");
    const features = await this.limits.features();
    const has = (f: PlanFeature) => !features || features.includes(f);
    const others = { id: { not: id }, ...orderAccess(user) };
    const ci = (v: string) => ({ equals: v.trim(), mode: "insensitive" as const });

    // The forwarder: same port pair first, then the same supplier.
    let forwarder: { name: string; refNo: string; why: "route" | "supplier" } | null = null;
    if (has("shipping")) {
      // Shipment 1's ports, else what the terms give (E/F terms load at the place, C/D terms discharge there).
      const { portOfLoading: pol, portOfDischarge: pod } = portsOf(o, o.shipments[0]);
      const pick = { forwarder: true, order: { select: { refNo: true } } } as const;
      const byRoute =
        pol && pod
          ? await this.prisma.db.shipment.findFirst({
              where: { forwarder: { not: null }, portOfLoading: ci(pol), portOfDischarge: ci(pod), order: others },
              orderBy: { createdAt: "desc" },
              select: pick,
            })
          : null;
      const supplierIds = [...new Set(o.lines.map((l) => l.supplierId!))];
      const bySupplier =
        !byRoute && supplierIds.length
          ? await this.prisma.db.shipment.findFirst({
              where: { forwarder: { not: null }, order: { ...others, lines: { some: { supplierId: { in: supplierIds } } } } },
              orderBy: { createdAt: "desc" },
              select: pick,
            })
          : null;
      const hit = byRoute ?? bySupplier;
      if (hit?.forwarder) forwarder = { name: hit.forwarder, refNo: hit.order.refNo, why: byRoute ? "route" : "supplier" };
    }

    // The banks of this customer's last LC or bank contract.
    let banks: { customerBank: string | null; ourBank: string | null; refNo: string } | null = null;
    if (has("bank_contracts")) {
      const last = await this.prisma.db.orderBankContract.findFirst({
        where: { OR: [{ customerBank: { not: null } }, { ourBank: { not: null } }], order: { ...others, customerId: o.customerId } },
        orderBy: { createdAt: "desc" },
        select: { customerBank: true, ourBank: true, order: { select: { refNo: true } } },
      });
      if (last) banks = { customerBank: last.customerBank, ourBank: last.ourBank, refNo: last.order.refNo };
    }

    // The lead time of the accepted quote, and the ready date it gives from the day we ordered (or today).
    const rev = await this.prisma.db.quotationRevision.findUnique({
      where: { id: o.revisionId },
      select: {
        options: {
          where: { status: "accepted" },
          take: 1,
          select: { leadTime: true, supplierBasis: true, supplierBasisPlace: true },
        },
      },
    });
    const option = rev?.options[0] ?? null;
    const text = option?.leadTime ?? null;
    const days = leadDays(text);
    const from = fromDbDateOrNull(o.supplierOrderedOn) ?? this.clock.today();
    return {
      forwarder,
      banks,
      /** What a new shipment's ports start with: from the order's terms (portsOf). */
      ports: portsOf(o),
      /** Ship-by while empty: when the customer wanted it (the deal's "wanted by"). */
      shipBy: !o.shipBy && o.inquiry.requiredBy ? { on: fromDbDate(o.inquiry.requiredBy), from: o.inquiry.refNo } : null,
      leadTime: text ? { text, days, from, readyOn: days ? addDays(from, days) : null } : null,
      priceBasis: can(user, "sourcing.manage") && option?.supplierBasis ? { basis: option.supplierBasis, place: option.supplierBasisPlace } : null,
    };
  }
}

/** "45 days", "8-10 weeks", "2 months after the deposit" → days (the longer end of a range); null when it says no number. */
export function leadDays(text: string | null): number | null {
  if (!text) return null;
  const m = /(\d+)(?:\s*(?:-|–|to)\s*(\d+))?\s*(working days?|days?|weeks?|wks?|months?)/i.exec(text);
  if (!m) return null;
  const n = Number(m[2] ?? m[1]);
  const unit = m[3]!.toLowerCase();
  const days = unit.startsWith("month") ? n * 30 : unit.startsWith("w") && !unit.startsWith("working") ? n * 7 : unit.startsWith("working") ? Math.ceil((n * 7) / 5) : n;
  return days > 0 && days <= 730 ? days : null;
}
