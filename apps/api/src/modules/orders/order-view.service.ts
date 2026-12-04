import { Injectable } from "@nestjs/common";
import { decimalToMinor, fromDbDate, fromDbDateOrNull } from "@kebo/database";
import { documentTotals, fromMinor } from "@kebo/money";
import {
  can,
  balanceTermsOf,
  isLeadFrom,
  isWarrantyFrom,
  offerTermsOf,
  nextStage,
  orderNeeds,
  ORDER_STAGE_HINT,
  ORDER_STAGE_LABEL,
  previousStage,
  STAGE_BUTTON,
  type OrderFacts,
  orderWord,
  routeAsAccepted,
} from "@kebo/shared";
import { dateIn } from "@kebo/utils";
import { PrismaService } from "../../database/prisma.service";
import { Clock } from "../../common/time/clock.service";
import type { SessionUser } from "../../common/auth/session-user";
import { SettingsService } from "../settings/settings.service";
import { fxOf, moneyFacts, positionOf, type MoneyCtx } from "../billing/api";
import { LimitsService } from "../../common/company/limits.service";
import { chasesOf } from "../billing/api";
import { termsOf } from "../billing/api";
import { quotedTermsPrinted } from "./order-docs";
import { shipFacts } from "./shipment-facts";
import { readyByOf, readyOnOf, wordFactsOf } from "@kebo/database";
import { type OrderRow, orderLineNumbers, goodsOf, type LineShows, lineView, goodsSummary } from "./order-rows";
import { AGREED_CHANGED, shipByFromOf, agreedView } from "./agreed-terms";

/** An order as its page shows it: its facts, money, next step, documents, the supplier's terms and files. */
@Injectable()
export class OrderViewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly limits: LimitsService,
  ) {}

  /** Where the order stands with the customer (orderPosition: the same on every screen), in the order's currency. */
  moneyOf(o: OrderRow, fx: MoneyCtx) {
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
  facts(o: OrderRow, fx: MoneyCtx, chase?: OrderFacts["chase"]): OrderFacts {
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
  nextOf(o: OrderRow) {
    const to = o.status === "cancelled" ? null : nextStage(o.stage);
    return to ? { to, label: STAGE_BUTTON[to], stage: ORDER_STAGE_LABEL[to], hint: ORDER_STAGE_HINT[to] } : null;
  }

  async view(o: OrderRow, user: SessionUser) {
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

  /**
   * What each supplier of the order gives (its offer's terms), beside what we agreed with the customer (design
   * "terms that travel": the customer and the supplier, side by side): its delivery basis, lead time, payment
   * parts and warranty, what its goods cost us in the order's currency, and its ready date. People who see
   * supplier prices only.
   */
  async supplierTermsOf(user: SessionUser, o: OrderRow) {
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
   * The supplier's own quotation, catalogue and screenshots kept with the offer
   * this order was made from (evidence for what was bought), for people who
   * see supplier prices. The deal's URS and documents are the deal's files.
   */
  async supplierFilesOf(user: SessionUser, orderId: string) {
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

  /** What the screens show of the lines for this person and company. */
  async lineShows(user: SessionUser): Promise<LineShows> {
    return { delivered: await this.limits.allows("delivery_sat"), supplierPrices: can(user, "sourcing.manage") };
  }
}
