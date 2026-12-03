import { fromDbDate, fromDbDateOrNull, livePart, type Prisma, routeOf } from "@kebo/database";
import { fromMinor } from "@kebo/money";
import { routeFromQuotation, type FatResult, type SectionFacts, STORED } from "@kebo/shared";
import { SHIPMENT_ORDER, shipFacts } from "../orders/shipment-facts";
import { lcChecksOf, termsOf } from "../billing/api";
import { readyByOf, readyOnOf, readySelect } from "@kebo/database";
import { chargedExpenses, positionOf, reachedOn, type MoneyCtx } from "../billing/api";
import { dateIn } from "@kebo/utils";

/** What one order's sections are worked out from, read in one query. */
export const factsInclude = {
  paymentTerms: true,
  allocations: {
    where: livePart,
    orderBy: [{ on: "asc" }, { createdAt: "asc" }],
    select: { amount: true, bankCharges: true, on: true },
  },
  bankContract: true,
  receivables: { orderBy: { sortOrder: "asc" }, select: { amount: true, dueRule: true, part: true } },
  expenses: chargedExpenses,
  // Shipment 1 (the primary) first: the facts list them in their order.
  shipments: { orderBy: SHIPMENT_ORDER },
  documents: { select: { kind: true, status: true, number: true, issuedOn: true, shipmentId: true } },
  bankSteps: true,
  satChecks: { select: { result: true } },
  delivery: { select: { deliveredOn: true, satDoneOn: true, satSignedBy: true } },
  claims: { select: { status: true } },
  lines: {
    select: { type: true, quantity: true, receivedQty: true, packages: true, grossWeightKg: true, cbm: true, supplierId: true, supplier: { select: { name: true } } },
  },
  // Each supplier's ready date (the order's is the latest of them), and its factory test.
  ...readySelect,
  suppliers: { select: { ...readySelect.suppliers.select, fatPlannedOn: true, fatDoneOn: true, fatResult: true, supplier: { select: { name: true } } } },
} satisfies Prisma.OrderInclude;

export type FactsOrderRow = Prisma.OrderGetPayload<{ include: typeof factsInclude }>;

/**
 * The facts of one order (what every section's word is read from). `suppliers` comes from the order's money
 * (null when the person may not see supplier money).
 */
export function orderFactsOf(o: FactsOrderRow, suppliers: SectionFacts["suppliers"], timeZone: string, fx: MoneyCtx, lcCourierDays = 4): SectionFacts {
  // Where the order stands with the customer, as everywhere: the plan's deposit, what was charged to them.
  const position = positionOf(o, fx);
  const percent = position.depositPercent;
  const deposit = position.depositMinor;
  const depositIn = position.depositReceived;
  const goods = o.lines.filter((l) => l.type === "goods");
  const received = goods.filter((l) => Number(l.receivedQty) >= Number(l.quantity)).length;
  const sum = (f: (l: (typeof goods)[number]) => number) => goods.reduce((t, l) => t + f(l), 0);
  const b = o.bankContract;
  const ship = shipFacts(o.shipments);
  // A B/L or AWB row prints its shipment's number (Shipment 1's when it names none).
  const blOf = (shipmentId: string | null) => (ship.list.find((s) => s.id === shipmentId) ?? ship.primary)?.blNo ?? null;
  return {
    currency: o.currency,
    route: routeOf(o),
    shipMode: ship.primary?.mode ?? null,
    bankContract: b
      ? {
          status: b.status,
          number: b.number,
          amount: b.amount?.toFixed(2) ?? null,
          currency: b.currency,
          openedOn: fromDbDateOrNull(b.openedOn),
        }
      : null,
    depositPercent: percent,
    depositIn,
    depositOn: depositIn && deposit > 0 ? reachedOn(o.allocations, deposit) : null,
    deposit: fromMinor(deposit),
    due: fromMinor(position.dueMinor),
    received: fromMinor(Math.max(position.owedMinor - position.dueMinor, 0)),
    paidInFullOn: position.dueMinor === 0 ? reachedOn(o.allocations, position.owedMinor) : null,
    supplierOrderedOn: fromDbDateOrNull(o.supplierOrderedOn),
    supplierOrderNo: o.supplierOrderNo,
    suppliers,
    lcChecks: lcChecksOf({ ...o, readyOn: readyOnOf(o) }, lcCourierDays),
    routeFromQuotation: routeFromQuotation(termsOf(o), o.balanceTerms),
    readyOn: readyOnOf(o),
    // Each supplier's own date (production items per supplier); one row when the lines name no supplier.
    readyBy: readyByOf(o).map((r) => ({ supplier: o.lines.find((l) => l.supplierId === r.supplierId)?.supplier?.name ?? null, readyOn: r.readyOn })),
    goods: { lines: goods.length, received },
    packedAt: o.packedAt ? dateIn(o.packedAt, timeZone) : null,
    packing: o.packedAt
      ? {
          packages: sum((l) => l.packages ?? 0),
          grossKg: sum((l) => Number(l.grossWeightKg ?? 0)).toLocaleString("en-US", { maximumFractionDigits: 2 }),
          cbm: sum((l) => Number(l.cbm ?? 0)).toFixed(2),
        }
      : null,
    shipments: ship.list.map((s) => ({
      status: s.status,
      mode: s.mode,
      forwarder: s.forwarder,
      bookingNo: s.bookingNo,
      containerNo: s.containerNo,
      sealNo: s.sealNo,
      loadedOn: fromDbDateOrNull(s.loadedOn),
      vessel: s.vessel,
      blNo: s.blNo,
      etd: fromDbDateOrNull(s.etd),
      eta: fromDbDateOrNull(s.eta),
      departedOn: fromDbDateOrNull(s.departedOn),
      arrivedOn: fromDbDateOrNull(s.arrivedOn),
      portOfDischarge: s.portOfDischarge,
    })),
    shippedOn: ship.shippedOn,
    blNo: ship.blNo,
    proforma: o.proformaNo ? { number: o.proformaNo, issuedOn: fromDbDateOrNull(o.proformaIssuedOn) } : null,
    documents: o.documents.map((d) => ({
      kind: d.kind,
      status: d.status,
      number: d.kind === "bill_of_lading" || d.kind === "airway_bill" ? blOf(d.shipmentId) : d.number,
      issuedOn: fromDbDateOrNull(d.issuedOn),
    })),
    bankSteps: o.bankSteps.map((s) => ({ step: s.step, doneOn: fromDbDate(s.doneOn), reference: s.reference })),
    deliveredOn: fromDbDateOrNull(o.delivery?.deliveredOn),
    satDoneOn: fromDbDateOrNull(o.delivery?.satDoneOn),
    satSignedBy: o.delivery?.satSignedBy ?? null,
    claims: { open: o.claims.filter((c) => c.status === "open" || STORED.claimStatus.read(c.status) === "with_supplier").length, total: o.claims.length },
    closedOn: o.status === "closed" ? (o.closedAt ? dateIn(o.closedAt, timeZone) : fromDbDate(o.orderedOn)) : null,
    // What the sections added.
    shipBy: fromDbDateOrNull(o.shipBy),
    fat: o.suppliers
      .filter((f) => f.fatPlannedOn || f.fatDoneOn || f.fatResult)
      .map((f) => ({
        supplier: f.supplier?.name ?? null,
        plannedOn: fromDbDateOrNull(f.fatPlannedOn),
        doneOn: fromDbDateOrNull(f.fatDoneOn),
        result: (f.fatResult as FatResult | null) ?? null,
      })),
  };
}
