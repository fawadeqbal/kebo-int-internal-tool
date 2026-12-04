import { fromDbDateOrNull, livePart, type Prisma } from "@kebo/database";
import {
  numberQuoteLines,
  type OrderGoods,
  type LineCondition,
} from "@kebo/shared";
import { caseRowsSelect, caseView } from "./line-cases";
import { chargedExpenses } from "../billing/api";
import { orderShipments, shipFacts } from "./shipment-facts";
import { readySelect } from "@kebo/database";

export const orderInclude = {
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

export type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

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

export const qty = (d: { toString(): string }) => Number(d.toString());

export const trimQty = (d: { toString(): string }) => String(qty(d));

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

export type LineRow = OrderRow["lines"][number];

/** What a line shows besides the order's own columns: what reached the customer (Delivery & SAT on), the supplier's price (people who see supplier prices). */
export interface LineShows {
  delivered: boolean;
  supplierPrices: boolean;
}

/** A line of the order as the screens get it: the order's columns, then what each step adds (received, packing, delivered, the supplier's price). */
export function lineView(l: LineRow, no: string, show: LineShows) {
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
export function goodsSummary(o: Pick<OrderRow, "lines" | "packedAt" | "shipments" | "shippingMarks">) {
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
