import { Injectable } from "@nestjs/common";
import { livePart, fromDbDate, fromDbDateOrNull, toDbDate, toDbDateOrNull, routeOf, termsSelect } from "@kebo/database";
import {
  bankStepsFor,
  BANK_STEP_LABEL,
  can,
  CLAIM_STATUS_LABEL,
  DEFAULT_SAT_CHECKS,
  deliveryConditionOf,
  flowSteps,
  ORDER_DOCUMENT_LABEL,
  portsOf,
  PAYMENT_ROUTE_SHORT,
  balanceWhenOf,
  lcChecksLine,
  documentsInUse,
  routeFromQuotation,
  routeSummary,
  type BankContractInput,
  type BankStepInput,
  type BankStepKind,
  type ClaimStatus,
  type OrderDocumentKind,
  type OrderDocumentStatus,
  type PaymentRouteInput,
  type Permission,
  type PlanFeature,
} from "@kebo/shared";
import { addDays, DomainError, ForbiddenError, GateError, NotFoundError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { setPaymentTerms } from "../orders/payment-terms";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import { LimitsService } from "../../common/company/limits.service";
import type { SessionUser } from "../../common/auth/session-user";
import { orderAccess } from "../../common/auth/order-access";
import { OrdersService } from "../orders/orders.service";
import { SettingsService } from "../settings/settings.service";
import { lcChecksOf, rebuildRoutePlan, termsOf } from "../billing/api";
import { readyByOf, readyOnOf, readySelect } from "@kebo/database";
import { chargedExpenses, fxOf } from "../billing/api";
import { SHIPMENT_ORDER } from "../orders/shipment-facts";
import { ShipmentCosts } from "../money/shipment-costs.service";
import { num, type FlowAction, documentIn, factsOf, depositInOf, type DocumentView, SYSTEM_DOCUMENTS, leadDays } from "./flow-facts";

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

  async must(user: SessionUser, permission: Permission, feature: PlanFeature | null, what: string) {
    if (feature) await this.limits.require(feature);
    if (!can(user, permission)) throw new ForbiddenError(`You cannot ${what}.`);
  }

  /** The order, locked for the change, if the person may see it and it is not cancelled. */
  async lockOrder(tx: Tx, user: SessionUser, id: string) {
    await tx.$queryRaw`select id from orders where id = ${id}::uuid for update`;
    const o = await tx.order.findFirst({ where: { id, ...orderAccess(user) }, include: { paymentTerms: true } });
    if (!o) throw new NotFoundError("Order");
    if (o.status === "cancelled") throw new DomainError("This order is cancelled.");
    return o;
  }

  /** Each change has its own action (flow.route, flow.shipment…), so the order's history can show it under its step. */
  async log(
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
      status: c.status as ClaimStatus,
      statusLabel: CLAIM_STATUS_LABEL[c.status as ClaimStatus],
      openedOn: fromDbDate(c.openedOn),
      resolvedOn: fromDbDateOrNull(c.resolvedOn),
      resolution: c.resolution,
      amount: c.amount === null ? null : c.amount.toFixed(2),
      currency: c.currency,
      bearer: c.bearer,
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
      supplier: {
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

  /* ---------------------------------------------------------------- shared by the steps (shipping, delivery, documents) */

  /**
   * The order's checks: what looks out of order in a save. A screen that can ask (`ask`) gets 409 "confirm"
   * with what was seen; sent again with `confirm` and why, it is saved and the history keeps the exception.
   * Returns the words for the history (" (went ahead: …)"), empty when nothing was out of order.
   */
  checked(seen: string[], input: { ask?: boolean; confirm?: boolean; reason?: string }): string {
    if (!seen.length || (!input.ask && !input.confirm)) return "";
    if (!input.confirm) throw new GateError(seen.join(" "), "confirm");
    if (!input.reason?.trim()) throw new DomainError("Say why it is saved anyway.");
    return ` (went ahead: ${seen.join(" ")} Why: ${input.reason.trim()})`;
  }

  /** The order a flow row belongs to (row-level security keeps it to this company); access is checked on the order. */
  async orderOf(table: "shipment" | "orderDocument" | "orderClaim", rowId: string) {
    const r =
      table === "shipment"
        ? await this.prisma.db.shipment.findUnique({ where: { id: rowId }, select: { orderId: true } })
        : table === "orderDocument"
          ? await this.prisma.db.orderDocument.findUnique({ where: { id: rowId }, select: { orderId: true } })
          : await this.prisma.db.orderClaim.findUnique({ where: { id: rowId }, select: { orderId: true } });
    if (!r) throw new NotFoundError(table === "shipment" ? "Shipment" : table === "orderDocument" ? "Document" : "Claim");
    return r.orderId;
  }

  /* ---------------------------------------------------------------- the bank chain */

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
