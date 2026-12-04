import { fromDbDateOrNull, type Prisma, routeOf, type WithTerms } from "@kebo/database";
import {
  bankStepsFor,
  documentDone,
  ORDER_DOCUMENT_LABEL,
  documentsInUse,
  type BankStepKind,
  type ClaimStatus,
  type FlowFacts,
  type OrderStage,
  type SatResult,
  type ShipMode,
  type ShipmentStatus,
  type OrderDocumentKind,
  type OrderDocumentStatus,
  warrantyLine,
  shipmentIn,
  shipmentLeft,
} from "@kebo/shared";
import { readyOnOf } from "@kebo/database";
import { positionOf, type PositionFacts, type MoneyCtx } from "../billing/api";

export const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

export type FlowAction =
  "route" | "bank_contract" | "supplier_order" | "purchase_order" | "production" | "shipment" | "document" | "bank_step" | "delivery" | "sat" | "claim";

/** The words an order's history says when what was agreed with a supplier changes (and counts them by). */
export const SUPPLIER_TERMS_CHANGED = "what was agreed with";

export const warrantyLineOf = (t: { warrantyMonths: number | null; warrantyFrom: string | null; warranty: string | null }) => warrantyLine(t);

/** What the step line is worked out from (see @kebo/shared flowSteps), for one order with its flow rows. */
export interface FlowRows {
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
  claims: { status: ClaimStatus }[];
}

/** Why a kind the app makes is not recorded by hand. */
export function madeByTheApp(kind: OrderDocumentKind) {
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
export function documentIn(o: Pick<FlowRows, "documents" | "proformaNo" | "packedAt">, kind: OrderDocumentKind) {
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
    openClaims: o.claims.filter((c) => c.status === "open" || c.status === "with_supplier").length,
  };
}

/** The deposit (the plan's deposit row, else the accepted %; with no deposit: everything) has come in, as orderPosition says. */
export function depositInOf(o: PositionFacts, fx: MoneyCtx) {
  return positionOf(o, fx).depositReceived;
}

export interface DocumentView {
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
export const SYSTEM_DOCUMENTS: Partial<Record<OrderDocumentKind, "proforma" | "packing-list">> = {
  proforma_invoice: "proforma",
  packing_list: "packing-list",
};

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
