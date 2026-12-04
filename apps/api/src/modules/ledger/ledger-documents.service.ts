import { Injectable } from "@nestjs/common";
import { liveFile, livePurchase, livePart, decimalToMinor, fromDbDate } from "@kebo/database";
import { payInstalments } from "@kebo/money";
import {
} from "@kebo/shared";
import { todayIn } from "@kebo/utils";
import { PrismaService } from "../../database/prisma.service";
import { Clock } from "../../common/time/clock.service";
import { SettingsService } from "../settings/settings.service";
import { livePlansOf } from "../billing/api";
import { minor } from "./ledger-rows";

/** The document behind a ledger entry: what it was, and what it settled. */
@Injectable()
export class LedgerDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
  ) {}

  /** The document a posting comes from: where it is, its file, who recorded and approved it, what it settles. */
  async documentOf(type: string, sourceId: string) {
    const db = this.prisma.db;
    const base = {
      type,
      id: sourceId,
      orderId: null as string | null,
      customerId: null as string | null,
      supplierId: null as string | null,
      userId: null as string | null,
    };
    const out = {
      ...base,
      label: "",
      /** Its proof or receipt, opened at /files/<id>. */
      file: null as { id: string; name: string } | null,
      recordedBy: null as string | null,
      approvedBy: null as string | null,
      settles: null as string | null,
      removed: null as { at: Date; reason: string | null } | null,
      /** The payment on an order it is (its receipt prints from it). */
      partId: null as string | null,
    };
    const approval = async (id: string) => {
      const s = await db.moneySubmission.findFirst({
        where: { createdId: id, status: "approved" },
        select: { submittedBy: { select: { name: true } }, decidedBy: { select: { name: true } }, submittedAt: true },
      });
      return s
        ? {
            recordedBy: `${s.submittedBy.name} · sent for approval ${todayIn(this.clock.timeZone, s.submittedAt)}`,
            approvedBy: s.decidedBy?.name ?? null,
          }
        : null;
    };
    if (type === "movement") {
      const other = await db.moneyMovement.findUnique({
        where: { id: sourceId },
        include: {
          account: { select: { name: true } },
          toAccount: { select: { name: true } },
          party: { select: { name: true } },
          recordedBy: { select: { name: true } },
          files: liveFile,
          allocations: { where: { target: "purchase" }, include: { purchaseOrder: { select: { id: true, refNo: true, customerId: true } } }, take: 1 },
        },
      });
      if (other?.direction === "move")
        return {
          ...out,
          label: `${other.account?.name ?? ""} → ${other.toAccount?.name ?? ""}`,
          recordedBy: other.recordedBy.name,
          removed: other.voidedAt ? { at: other.voidedAt, reason: other.voidReason } : null,
        };
      if (other?.partyRole === "supplier") {
        const p = other.allocations[0];
        return {
          ...out,
          orderId: p?.purchaseOrderId ?? null,
          customerId: p?.purchaseOrder?.customerId ?? null,
          supplierId: other.partyId,
          label: `Payment to ${other.party?.name ?? ""} for ${p?.purchaseOrder?.refNo ?? ""}`,
          file: other.files[0] ? { id: other.files[0].id, name: other.files[0].fileName } : null,
          recordedBy: other.recordedBy.name,
          settles: p ? await this.settlesOfSupplierPayment(p.id) : null,
          removed: other.voidedAt ? { at: other.voidedAt, reason: other.voidReason } : null,
        };
      }
      const m = await db.moneyMovement.findUnique({
        where: { id: sourceId },
        include: { allocations: { where: { later: false }, select: { id: true, orderId: true, amount: true, order: { select: { refNo: true } } } }, recordedBy: { select: { name: true } } },
      });
      if (!m) return out;
      const parts = m.allocations.filter((a) => a.order);
      const one = parts.length === 1 && decimalToMinor(m.allocatable) === decimalToMinor(parts[0]!.amount) ? parts[0]! : null;
      const a = await approval(one?.id ?? m.id);
      return {
        ...out,
        // On its order when it pays one (credit left over or not); the payment on it when it pays it exactly.
        orderId: one?.orderId ?? (new Set(parts.map((p) => p.orderId)).size === 1 ? parts[0]!.orderId : null),
        partId: one?.id ?? null,
        customerId: m.partyId,
        label: m.direction === "out" ? "Credit refunded" : one ? `Payment on ${one.order!.refNo}` : "One transfer over several orders",
        file: other?.files[0] ? { id: other.files[0].id, name: other.files[0].fileName } : null,
        recordedBy: a?.recordedBy ?? m.recordedBy.name,
        approvedBy: a?.approvedBy ?? null,
        settles:
          m.direction === "out"
            ? null
            : one
              ? await this.settlesOfPayment(one.id, one.orderId!)
              : `Pays ${[...new Set(parts.map((p) => p.order!.refNo))].join(", ") || "the customer's credit"}`,
        removed: m.voidedAt ? { at: m.voidedAt, reason: m.voidReason } : null,
      };
    }
    if (type === "allocation") {
      const x = await db.allocation.findUnique({
        where: { id: sourceId },
        include: { movement: { select: { partyId: true } }, order: { select: { refNo: true } }, recordedBy: { select: { name: true } } },
      });
      if (!x) return out;
      return {
        ...out,
        customerId: x.movement.partyId,
        orderId: x.orderId,
        partId: x.later && x.target === "order" ? x.id : null,
        label: x.target === "fee" ? "Cancellation fee" : !x.later ? `Kept from cancelled ${x.order?.refNo ?? ""} as credit` : `Paid from the customer's credit for ${x.order?.refNo ?? ""}`,
        recordedBy: x.recordedBy.name,
        settles: x.later && x.orderId ? await this.settlesOfPayment(x.id, x.orderId) : null,
        removed: x.later && x.voidedAt ? { at: x.voidedAt, reason: x.voidReason } : null,
      };
    }
    if (type === "expense") {
      const e = await db.expense.findUnique({
        where: { id: sourceId },
        include: {
          files: liveFile,
          order: { select: { refNo: true } },
          supplier: { select: { name: true } },
          paidBy: { select: { name: true } },
          recordedBy: { select: { name: true } },
        },
      });
      if (!e) return out;
      const a = await approval(e.id);
      const settles =
        e.borneBy === "customer" && e.order
          ? `Charged to the customer on ${e.order.refNo}`
          : e.borneBy === "supplier" && e.supplier
            ? `Taken off what we owe ${e.supplier.name}`
            : e.ownMoney && e.paidBy
              ? e.repaidOn
                ? `Repaid to ${e.paidBy.name} on ${fromDbDate(e.repaidOn)}`
                : `We owe ${e.paidBy.name} until it is repaid`
              : e.payLater
                ? e.repaidOn
                  ? `Paid on ${fromDbDate(e.repaidOn)}`
                  : `We owe ${e.payee ?? "it"} until it is paid`
                : null;
      return {
        ...out,
        orderId: e.orderId,
        customerId: e.customerId,
        supplierId: e.supplierId,
        userId: e.ownMoney ? e.paidById : null,
        label: e.description,
        file: e.files[0] ? { id: e.files[0].id, name: e.files[0].fileName } : null,
        recordedBy: a?.recordedBy ?? e.recordedBy.name,
        approvedBy: a?.approvedBy ?? null,
        settles,
        removed: e.voidedAt ? { at: e.voidedAt, reason: e.voidReason } : null,
      };
    }
    if (type === "order" || type === "fx_order" || type === "purchase_order" || type === "fx_supplier") {
      const [orderId, supplierId] = sourceId.split(":") as [string, string | undefined];
      const o = await db.order.findUnique({
        where: { id: orderId },
        select: { id: true, refNo: true, customerId: true, status: true, cancellation: { select: { cancelledAt: true, reason: true } } },
      });
      if (!o) return out;
      return {
        ...out,
        orderId: o.id,
        customerId: o.customerId,
        supplierId: supplierId ?? null,
        label:
          type === "order"
            ? `Order ${o.refNo}`
            : type === "purchase_order"
              ? `What we owe the supplier on ${o.refNo}`
              : `Exchange difference on ${o.refNo}`,
        removed: o.status === "cancelled" && o.cancellation ? { at: o.cancellation.cancelledAt, reason: o.cancellation.reason } : null,
      };
    }
    if (type === "account") {
      const a = await db.moneyAccount.findUnique({ where: { id: sourceId }, select: { name: true } });
      return { ...out, label: a ? `Opening balance of ${a.name}` : "Opening balance" };
    }
    return out;
  }

  /** The instalments of the customer's plan a payment paid (counted in date order with the others). */
  private async settlesOfPayment(paymentId: string, orderId: string) {
    const db = this.prisma.db;
    const [payments, plans] = await Promise.all([
      db.allocation.findMany({
        where: { orderId, ...livePart },
        orderBy: [{ on: "asc" }, { createdAt: "asc" }],
        select: { id: true, amount: true, bankCharges: true },
      }),
      livePlansOf(db, [orderId]),
    ]);
    const at = payments.findIndex((p) => p.id === paymentId);
    if (at < 0) return null;
    const before = payments.slice(0, at).reduce((t, p) => t + minor(p.amount) + minor(p.bankCharges), 0);
    const after = before + minor(payments[at]!.amount) + minor(payments[at]!.bankCharges);
    const items = plans.get(orderId)?.items ?? [];
    const was = payInstalments(items, before);
    const now = payInstalments(items, after);
    const touched = now.flatMap((x, i) =>
      x.paidMinor > was[i]!.paidMinor ? [`${x.item.label} (plan row ${i + 1})${x.openMinor <= 0 ? " · now paid" : " · part paid"}`] : [],
    );
    const order = await db.order.findUnique({ where: { id: orderId }, select: { refNo: true } });
    return touched.length ? `${touched.join(", ")} on ${order?.refNo ?? ""}` : null;
  }

  /** The parts of the supplier's plan a payment paid. */
  private async settlesOfSupplierPayment(id: string) {
    const db = this.prisma.db;
    const part = await db.allocation.findUnique({ where: { id }, include: { movement: { select: { partyId: true, currency: true } } } });
    if (!part?.purchaseOrderId) return null;
    const p = { orderId: part.purchaseOrderId, supplierId: part.movement.partyId!, currency: part.movement.currency };
    const [paid, plan] = await Promise.all([
      db.allocation
        .findMany({
          where: { ...livePurchase, purchaseOrderId: p.orderId, movement: { partyId: p.supplierId, currency: p.currency } },
          orderBy: [{ on: "asc" }, { createdAt: "asc" }],
          select: { id: true, share: true },
        })
        .then((rows) => rows.map((x) => ({ id: x.id, amount: x.share }))),
      db.invoice.findMany({
        where: { purchaseOrderId: p.orderId, supplierId: p.supplierId, currency: p.currency },
        orderBy: { sortOrder: "asc" },
        select: { label: true, amount: true },
      }),
    ]);
    const at = paid.findIndex((x) => x.id === id);
    if (at < 0 || !plan.length) return null;
    const items = plan.map((r) => ({ label: r.label, amountMinor: minor(r.amount) }));
    const before = paid.slice(0, at).reduce((t, x) => t + minor(x.amount), 0);
    const was = payInstalments(items, before);
    const now = payInstalments(items, before + minor(paid[at]!.amount));
    const touched = now.flatMap((x, i) =>
      x.paidMinor > was[i]!.paidMinor
        ? [`${x.item.label} (their plan row ${i + 1})${x.openMinor <= 0 ? " · now paid" : " · part paid"}`]
        : [],
    );
    return touched.length ? touched.join(", ") : null;
  }
}
