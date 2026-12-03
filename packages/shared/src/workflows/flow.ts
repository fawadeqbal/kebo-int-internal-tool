import { STORED, withOldKeys } from "../stored-values";
import type {
  BankContractStatus,
  BankStepKind,
  ClaimStatus,
  DeliveryCondition,
  LineCondition,
  SupplierRequestStatus,
  OrderDocumentKind,
  OrderDocumentStatus,
  OrderStage,
  PaymentRoute,
  SatResult,
  ShipMode,
  ShipmentStatus,
} from "../enums";
import type { Tone } from "../labels";
import type { PlanFeature } from "../platform";

/**
 * The order flow after the customer accepts, as one line of steps:
 *
 *   Payment → Supplier order → Production → Shipping → Documents & bank → Delivery & SAT
 *
 * Each step belongs to a module the platform admin can switch off for a company
 * ("less management"); a switched-off step is left out, never blocking. Nothing
 * here touches the database: the API, the web and the phone app share it.
 */

/** How the customer pays, one name everywhere (quotation, accept window, order, papers). */
export const PAYMENT_ROUTE_LABEL: Record<PaymentRoute, string> = {
  informal: "Informal",
  bank_contract: "Bank contract",
  letter_of_credit: "Letter of credit (LC)",
};
/** What each route covers, in a few words (the line under a route choice). */
export const PAYMENT_ROUTE_HINT: Record<PaymentRoute, string> = {
  informal: "T/T, cash, Alipay, WeChat",
  bank_contract: "Through the banks",
  letter_of_credit: "LC at sight or after days",
};
/** The same names where space is short (tables, tags). */
export const PAYMENT_ROUTE_SHORT: Record<PaymentRoute, string> = { informal: "Informal", bank_contract: "Bank contract", letter_of_credit: "LC" };

export const BANK_CONTRACT_STATUS_LABEL: Record<BankContractStatus, string> = {
  draft: "Draft",
  opened: "Opened",
  amended: "Amended",
  documents_presented: "Documents presented",
  paid: "Paid",
  closed: "Closed",
};
export const BANK_CONTRACT_STATUS_TONE: Record<BankContractStatus, Tone> = {
  draft: "neutral",
  opened: "info",
  amended: "warn",
  documents_presented: "info",
  paid: "ok",
  closed: "neutral",
};

export const SUPPLIER_REQUEST_STATUS_LABEL: Record<SupplierRequestStatus, string> = { sent: "Asked", quoted: "Quoted", declined: "Declined", no_reply: "No reply" };
export const SUPPLIER_REQUEST_STATUS_TONE: Record<SupplierRequestStatus, Tone> = { sent: "info", quoted: "ok", declined: "neutral", no_reply: "warn" };

/** How a supplier was asked for a price. */
export const REQUEST_CHANNELS = ["wechat", "email", "whatsapp", "phone", "visit", "other"] as const;
export type RequestChannel = (typeof REQUEST_CHANNELS)[number];
export const REQUEST_CHANNEL_LABEL: Record<RequestChannel, string> = { wechat: "WeChat", email: "Email", whatsapp: "WhatsApp", phone: "Phone", visit: "Visit", other: "Other" };

export const SHIP_MODE_LABEL: Record<ShipMode, string> = { sea: "Sea", air: "Air", road: "Road", rail: "Rail" };
export const SHIPMENT_STATUS_LABEL: Record<ShipmentStatus, string> = {
  planned: "Planned",
  booked: "Booked",
  loaded: "Loaded",
  departed: "On the way",
  arrived: "Arrived",
  cleared: "Cleared customs",
};
export const SHIPMENT_STATUS_TONE: Record<ShipmentStatus, Tone> = { planned: "neutral", booked: "info", loaded: "info", departed: "info", arrived: "ok", cleared: "ok" };

export const ORDER_DOCUMENT_LABEL: Record<OrderDocumentKind, string> = {
  bill_of_lading: "Bill of lading (B/L)",
  airway_bill: "Air waybill (AWB)",
  packing_list: "Packing list",
  commercial_invoice: "Commercial invoice",
  proforma_invoice: "Proforma invoice",
  sales_contract: "Sales contract",
  certificate_of_origin: "Certificate of origin (FTA)",
  insurance: "Insurance certificate",
  inspection: "Inspection certificate",
  other: "Other document",
};
export const ORDER_DOCUMENT_STATUS_LABEL: Record<OrderDocumentStatus, string> = { missing: "Missing", draft: "Draft", ready: "Ready", elsewhere: "Kept elsewhere" };
export const ORDER_DOCUMENT_STATUS_TONE: Record<OrderDocumentStatus, Tone> = { missing: "warn", draft: "info", ready: "ok", elsewhere: "neutral" };

/** A paper of the set counts as done when it is ready or kept elsewhere (no file in the app). */
export const documentDone = (status: OrderDocumentStatus | string) => status === "ready" || status === "elsewhere";

export const BANK_STEP_LABEL: Record<BankStepKind, string> = {
  sent_to_our_bank: "Documents handed to our bank",
  couriered_to_customer_bank: "Couriered to the customer's bank",
  customer_bank_received: "Documents reached their bank",
  copies_to_customer: "Copies sent to the customer",
  customer_paid_bank: "Customer paid their bank",
  bank_paid_us: "Money reached us",
};

export const DELIVERY_CONDITION_LABEL: Record<DeliveryCondition, string> = { good: "Good", minor_damage: "Minor damage", damaged: "Damaged", partial: "Partly delivered" };
export const DELIVERY_CONDITION_TONE: Record<DeliveryCondition, Tone> = { good: "ok", minor_damage: "warn", damaged: "bad", partial: "warn" };
export const LINE_CONDITION_LABEL: Record<LineCondition, string> = { good: "Good", minor_damage: "Minor damage", damaged: "Damaged", missing: "Missing" };
export const LINE_CONDITION_TONE: Record<LineCondition, Tone> = { good: "ok", minor_damage: "warn", damaged: "bad", missing: "bad" };

/**
 * The condition the goods arrived in, worked out from the goods lines (the only place it is recorded):
 * the worst of them. Damaged beats partly delivered (a line missing, or fewer than ordered) beats minor
 * damage beats good. Lines not checked do not count; null until one has been.
 */
export function deliveryConditionOf(
  lines: readonly { quantity: { toString(): string }; deliveredQty: { toString(): string }; deliveredCondition: string | null }[],
): DeliveryCondition | null {
  const checked = lines.filter((l) => l.deliveredCondition);
  if (!checked.length) return null;
  const short = (l: (typeof checked)[number]) => l.deliveredCondition === "missing" || Number(String(l.deliveredQty)) < Number(String(l.quantity));
  if (checked.some((l) => l.deliveredCondition === "damaged")) return "damaged";
  if (checked.some(short)) return "partial";
  if (checked.some((l) => l.deliveredCondition === "minor_damage")) return "minor_damage";
  return "good";
}

export const SAT_RESULT_LABEL: Record<SatResult, string> = { pending: "Not checked", pass: "Pass", fail: "Fail", not_applicable: "N/A" };
export const SAT_RESULT_TONE: Record<SatResult, Tone> = { pending: "neutral", pass: "ok", fail: "bad", not_applicable: "neutral" };

export const CLAIM_STATUS_LABEL: Record<ClaimStatus, string> = withOldKeys({ open: "Open", with_supplier: "With the supplier", resolved: "Resolved", rejected: "Rejected" }, STORED.claimStatus);
export const CLAIM_STATUS_TONE: Record<ClaimStatus, Tone> = withOldKeys({ open: "bad", with_supplier: "warn", resolved: "ok", rejected: "neutral" }, STORED.claimStatus);

/** What a site acceptance test usually checks; a new order's SAT list starts from these. */
export const DEFAULT_SAT_CHECKS = [
  "Machine and parts match the packing list",
  "No transport damage",
  "Installed and levelled",
  "Power, air and water connected",
  "Test run at rated speed",
  "Output quality accepted by the customer",
  "Operators trained",
  "Manuals and spare parts handed over",
] as const;

const isBank = (route: PaymentRoute | null) => route === "bank_contract" || route === "letter_of_credit";

/** The papers the shipment needs, by how the customer pays and how it ships. */
export function requiredDocuments(route: PaymentRoute | null, mode: ShipMode | null = "sea"): OrderDocumentKind[] {
  const transport: OrderDocumentKind = mode === "air" ? "airway_bill" : "bill_of_lading";
  const base: OrderDocumentKind[] = [transport, "packing_list", "commercial_invoice", "certificate_of_origin"];
  if (!isBank(route)) return base;
  const bank: OrderDocumentKind[] = [...base, "proforma_invoice", "sales_contract"];
  return route === "letter_of_credit" ? [...bank, "insurance"] : bank;
}

/** The documents' trip: through both banks on a bank contract or LC; straight to the customer otherwise. */
export function bankStepsFor(route: PaymentRoute | null): BankStepKind[] {
  if (route === "letter_of_credit")
    // An LC's deferred days count from the day the papers reached the customer's bank.
    return ["sent_to_our_bank", "couriered_to_customer_bank", "customer_bank_received", "copies_to_customer", "customer_paid_bank", "bank_paid_us"];
  return isBank(route) ? ["sent_to_our_bank", "couriered_to_customer_bank", "copies_to_customer", "customer_paid_bank", "bank_paid_us"] : ["copies_to_customer"];
}

export const FLOW_STEPS = ["payment", "supplier", "production", "shipping", "documents", "delivery"] as const;
export type FlowStep = (typeof FLOW_STEPS)[number];

export const FLOW_STEP_LABEL: Record<FlowStep, string> = withOldKeys({
  payment: "Payment",
  supplier: "Purchase order",
  production: "Production",
  shipping: "Shipping",
  documents: "Documents & bank",
  delivery: "Delivery & SAT",
}, STORED.step);

/** The module each step belongs to; with it switched off the step is left out. Payment and the supplier order are always there. */
export const FLOW_STEP_FEATURE: Partial<Record<FlowStep, PlanFeature>> = withOldKeys({
  production: "production",
  shipping: "shipping",
  documents: "bank_documents",
  delivery: "delivery_sat",
}, STORED.step);

export type FlowState = "done" | "current" | "todo" | "off";

export interface FlowFacts {
  stage: OrderStage;
  cancelled: boolean;
  route: PaymentRoute | null;
  /** The deposit (or everything, with no deposit) has come in. */
  depositIn: boolean;
  supplierOrderedOn: string | null;
  /** The goods lines, and how many came from the supplier in full. */
  production: { lines: number; received: number };
  readyOn: string | null;
  shipments: { total: number; departed: number; arrived: number };
  documents: { required: number; ready: number };
  bankSteps: { required: number; done: number };
  deliveredOn: string | null;
  sat: { total: number; passed: number; failed: number; doneOn: string | null };
  openClaims: number;
}

export interface FlowStepView {
  key: FlowStep;
  label: string;
  state: FlowState;
  /** One short line: what is done or what it waits for. */
  sub: string;
}

const after = (stage: OrderStage, than: OrderStage) => ["confirmed", "in_production", "shipped", "done"].indexOf(stage) > ["confirmed", "in_production", "shipped", "done"].indexOf(than);

/**
 * The steps with their state. The first step not done is the current one; a
 * module switched off (features without it) shows as "off" and is skipped.
 * `features` null means every module (no plan limits).
 */
export function flowSteps(f: FlowFacts, features: readonly string[] | null): FlowStepView[] {
  const on = (s: FlowStep) => {
    const feature = FLOW_STEP_FEATURE[s];
    return !feature || !features || features.includes(feature);
  };
  const shippedStage = f.stage === "shipped" || f.stage === "done";
  const done: Record<FlowStep, boolean> = {
    // The route is asked for, never a gate: an order paid (or past Confirmed) has its payment step done.
    payment: f.depositIn || after(f.stage, "confirmed"),
    supplier: f.supplierOrderedOn !== null || after(f.stage, "confirmed"),
    production: (f.production.lines > 0 && f.production.received === f.production.lines) || shippedStage,
    shipping: f.shipments.total > 0 ? f.shipments.arrived === f.shipments.total : f.stage === "done",
    documents: f.documents.required > 0 && f.documents.ready >= f.documents.required && f.bankSteps.done >= f.bankSteps.required,
    delivery: f.deliveredOn !== null && f.sat.doneOn !== null && f.openClaims === 0,
  };
  const sub: Record<FlowStep, string> = {
    payment: f.depositIn ? (f.route === null ? "Deposit received · route not chosen" : "Deposit received") : f.route === null ? "Choose how the customer pays" : "Waiting for the deposit",
    supplier: f.supplierOrderedOn ? `Ordered ${f.supplierOrderedOn}` : "Place the order with the supplier",
    production: f.production.lines > 0 && f.production.received === f.production.lines ? "Goods received" : f.readyOn ? `Ready ${f.readyOn}` : "No ready date yet",
    shipping: f.shipments.total
      ? f.shipments.arrived === f.shipments.total
        ? "Arrived"
        : f.shipments.departed
          ? "On the way"
          : "Booked, not left yet"
      : shippedStage
        ? "Shipped"
        : "Not booked yet",
    documents: `${f.documents.ready} of ${f.documents.required} documents · ${f.bankSteps.done} of ${f.bankSteps.required} bank steps`,
    delivery: f.openClaims
      ? `${f.openClaims} open claim${f.openClaims === 1 ? "" : "s"}`
      : f.sat.doneOn
        ? "SAT signed off"
        : f.deliveredOn
          ? f.sat.total
            ? `SAT ${f.sat.passed} of ${f.sat.total} passed`
            : "Delivered, SAT to do"
          : "Not delivered yet",
  };
  let current = false;
  return FLOW_STEPS.map((key) => {
    let state: FlowState;
    if (!on(key)) state = "off";
    else if (done[key]) state = "done";
    else if (!current && !f.cancelled) {
      state = "current";
      current = true;
    } else state = "todo";
    return { key, label: FLOW_STEP_LABEL[key], state, sub: sub[key] };
  });
}
