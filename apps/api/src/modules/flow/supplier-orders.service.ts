import { Injectable } from "@nestjs/common";
import { decimalToMinor, livePart, fromDbDate, fromDbDateOrNull, toDbDate, toDbDateOrNull, type Prisma } from "@kebo/database";
import {
  can,
  type SupplierOrderInput,
  type SendPurchaseOrderInput,
  type SupplierTermsInput,
  leadWords,
} from "@kebo/shared";
import { fromMinor } from "@kebo/money";
import { DomainError, NotFoundError } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { AuditService } from "../../common/audit/audit.service";
import { Clock } from "../../common/time/clock.service";
import { LimitsService } from "../../common/company/limits.service";
import type { SessionUser } from "../../common/auth/session-user";
import { orderAccess } from "../../common/auth/order-access";
import { OrdersService } from "../orders/orders.service";
import { SettingsService } from "../settings/settings.service";
import { supplierPlansOf } from "../billing/api";
import { requireReason } from "../../common/audit/reason";
import { advancePaidOn, copyOfOffer, supplierAgreed, offerTermsSelect, poTermsSelect, readyFromLead, type OfferTermsRow } from "./supplier-terms";
import { readyByOf, readySelect } from "@kebo/database";
import { fxOf } from "../billing/api";
import { seedSupplierPlans } from "../billing/api";
import { SUPPLIER_TERMS_CHANGED, warrantyLineOf } from "./flow-facts";
import { FlowService } from "./flow.service";

/** The supplier side of an order: the supplier order, what was agreed with each supplier, and the purchase orders. */
@Injectable()
export class FlowSupplierOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly limits: LimitsService,
    private readonly orders: OrdersService,
    private readonly settings: SettingsService,
    private readonly flow: FlowService,
  ) {}

  /** The day we ordered from the supplier and their order number; only the fields sent change. */
  async setSupplierOrder(user: SessionUser, id: string, input: SupplierOrderInput) {
    await this.flow.must(user, "orders.update", null, "change orders");
    if (input.supplierOrderedOn && input.supplierOrderedOn > this.clock.today())
      throw new DomainError("The purchase order date cannot be in the future.");
    const event = await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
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
      await this.flow.log(tx, user, id, "supplier_order", `${o.refNo}: ${parts.join(", ") || "purchase order saved"}`, was, input);
      // Ordered from the supplier: the order is in production.
      return input.supplierOrderedOn && ordered ? this.orders.followFlow(tx, user, id, "in_production", "ordered from the supplier") : null;
    });
    await this.orders.announce(event);
    return this.flow.get(user, id);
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
    await this.flow.must(user, "orders.update", null, "change orders");
    await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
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
        oldValues: { ...snap(was), step: "supplier" },
        newValues: { ...snap({ ...next, leadFrom, warrantyFrom }), step: "supplier" },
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
    await this.flow.must(user, "orders.update", null, "change orders");
    if (input.sentOn > this.clock.today()) throw new DomainError("The day it was sent cannot be in the future.");
    const first = await this.prisma.tx(async (tx) => {
      const o = await this.flow.lockOrder(tx, user, id);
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
      await this.flow.log(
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
}
