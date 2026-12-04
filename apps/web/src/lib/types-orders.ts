import type { AttachedFileInfo } from "./types-money";
import type { OfferFile } from "./types-deals";
import type {
  BalanceTerms,
  Incoterm,
  LeadFrom,
  LineCondition,
  LineType,
  OrderStage,
  OrderStatus,
  OrderWord,
  PaperDetails,
  PaymentKind,
  PaymentMethod,
  RevisionStatus,
  ShipMode,
  TermPart,
  WarrantyFrom,
} from "@kebo/shared";
import type { Person } from "./types";

/** API response shapes for orders (four stages), their payments and the printed documents. Keep in step with apps/api/src/modules/orders. */

/** What an open order needs from someone now, and by when (null when done or cancelled). */
export interface OrderNeed {
  title: string;
  due: string;
  late: boolean;
}

/** The one button: the stage it moves to and what it says. */
export interface OrderNext {
  to: OrderStage;
  label: string;
  stage: string;
  hint: string;
}

/** A row of GET /orders (the board) and of GET /me/todo. */
export interface OrderRow {
  id: string;
  refNo: string;
  status: OrderStatus;
  stage: OrderStage;
  /** Where it stands in one word, worked out from what is stored: what every list, the board and its page show. */
  word: OrderWord;
  stageSince: string;
  customer: { id: string; name: string; country: string };
  inquiry: { id: string; refNo: string; title: string; assigneeId: string | null; assignee: Person | null };
  orderedOn: string;
  readyOn: string | null;
  shippedOn: string | null;
  currency: string;
  total: string;
  received: string;
  /** Expenses charged to the customer (part of due). */
  charged: string;
  due: string;
  next: OrderNext | null;
  needs: OrderNeed | null;
}

export type OrderDocumentKind = "proforma" | "packing-list";

/** GET /orders/:id */
export interface OrderView {
  id: string;
  refNo: string;
  /** The customer's PO / reference (given when they accepted). */
  customerRef?: string | null;
  /** The inquiry's contact person. */
  contactName?: string | null;
  /** The accepted quotation: number, revision, day, option and its delivery terms. */
  quotation?: { refNo: string; revisionId: string; number: number; acceptedOn: string | null; option: string | null; deliveryTerms: string | null };
  status: OrderStatus;
  stage: OrderStage;
  /** Where it stands in one word, worked out from what is stored. */
  word: OrderWord;
  stageSince: string;
  inquiry: { id: string; refNo: string; title: string; assigneeId: string | null; assignee: Person | null };
  customer: { id: string; name: string; country: string };
  orderedOn: string;
  /** Our ship-by (the promise to the customer). */
  shipBy: string | null;
  /** While ship-by is empty: when the customer wanted it (the deal's "wanted by"). */
  shipBySuggested?: string | null;
  /** The latest of the suppliers' ready dates (known once each has given one). */
  readyOn: string | null;
  /** Each supplier's own ready date. */
  readyBy?: { supplierId: string | null; name: string | null; readyOn: string | null }[];
  /** The shipments', never the order's: the earliest day one left, and Shipment 1's B/L. */
  shippedOn: string | null;
  blNo: string | null;
  /** Shipment 1, where shipped on, the B/L and the container live (null: no shipment yet). */
  shipment?: { id: string; mode: ShipMode; count: number; blNo: string | null; containerNo: string | null; departedOn: string | null } | null;
  /** The customer's PO day; who the goods are consigned to, who is told, where they are delivered. */
  customerPoOn?: string | null;
  consignee?: string | null;
  notifyParty?: string | null;
  deliveryAddress?: string | null;
  documentTitle: string | null;
  /** The contract destination (the default port of discharge of a new shipment). */
  portOfDischarge: string | null;
  /** Agreed with the customer (design "terms that travel"): the order's copy, else (an older order) its quotation's. */
  agreed?: AgreedView;
  /** How the order's papers print (Documents › How the papers print). */
  papers?: {
    /** The agreed payment conditions are printed (always, while the route is the one accepted). */
    conditionsPrinted: boolean;
    /** The route differs from the one accepted: printing them is a choice. */
    conditionsChoice: boolean;
  };
  currency: string;
  total: string;
  /** The lines before the discount, and the discount ("0.00": none). */
  subtotal: string;
  discount: string;
  depositPercent: number;
  balanceTerms: BalanceTerms;
  incoterm: Incoterm;
  incotermPlace: string | null;
  /** Where the order stands with the customer (one position for every screen and paper). */
  money: {
    total: string;
    /** Expenses charged to the customer: part of what is due. */
    charged: string;
    /** The deposit asked for: the plan's deposit row (else the accepted %), and that as a %. */
    deposit: string;
    depositPercent: number;
    received: string;
    bankCharges: string;
    /** Still due: total + charged − received. */
    due: string;
    depositDue: string;
    status: PaymentStatus;
  };
  next: OrderNext | null;
  back: { to: OrderStage; label: string } | null;
  needs: OrderNeed | null;
  history: {
    id: string;
    from: OrderStage | null;
    to: OrderStage;
    note: string | null;
    confirmed: boolean;
    /** Null for moves the system made (e.g. the stage following the order's data). */ by: Person | null;
    at: string;
  }[];
  /** Null `at` on orders cancelled before the date was kept (migrated data). */
  cancelled: {
    at: string | null;
    reason: string | null;
    /** What happened to the money: credit | refund | fee; to the supplier's: refund_due | loss. */
    customerMoney?: string | null;
    supplierMoney?: string | null;
  } | null;
  lines: OrderLineView[];
  goods: OrderGoodsView;
  documents: ({ kind: "quotation"; label: string; revisionId: string } | { kind: OrderDocumentKind; label: string })[];
  /** The proforma's number once issued (KEB260916TN07); null while it is a draft. */
  proforma: { number: string; issuedOn: string | null } | null;
  /** The chosen supplier's own quotation, catalogue and screenshots (people who see supplier prices). */
  supplierFiles: (OfferFile & { supplier: string })[];
  /** What each supplier gives, beside what was agreed with the customer (people who see supplier prices). */
  supplierTerms?: {
    supplier: { id: string; name: string };
    offer: { id: string; reference: string | null; receivedOn: string };
    basis: Incoterm | null;
    basisPlace: string | null;
    terms: { leadDays: number | null; leadFrom: LeadFrom | null; parts: TermPart[]; warrantyMonths: number | null; warrantyFrom: WarrantyFrom | null };
    costMinor: number;
    readyOn: string | null;
  }[];
}

/** What was agreed with the customer: Delivery, Warranty and Conditions as the order has them, and as quoted. */
export interface AgreedTerms {
  portOfDischarge: string | null;
  leadDays: number | null;
  leadFrom: LeadFrom | null;
  leadTime: string | null;
  warrantyMonths: number | null;
  warrantyFrom: WarrantyFrom | null;
  warranty: string | null;
  deliveryConditions: string | null;
  paymentConditions: string | null;
  notes: string | null;
  warrantyLine: string | null;
}
export interface AgreedView extends AgreedTerms {
  /** The order has its own copy (false: an older order, shown from its quotation). */
  copied: boolean;
  /** Ship by was typed by hand. */
  shipByTyped: boolean;
  /** How ship by came about (null: nothing to say — an older order, or no lead time). */
  shipByFrom: { by: "typed" } | { by: "deposit"; on: string | null } | { by: "order"; on: string } | { by: "drawings" } | null;
  /** Changed on the order this many times after the quotation was accepted. */
  changes: number;
  quoted: AgreedTerms;
}

/** The packing list figures of one goods line (null until filled in). */
/** One row of an item's packing: `count` identical cases, each this size (mm); the weights and volume are the row's. */
export interface LineCase {
  caseNo: string | null;
  count: number;
  packageType: string;
  lengthMm: number | null;
  widthMm: number | null;
  heightMm: number | null;
  netWeightKg: string | null;
  grossWeightKg: string | null;
  cbm: string | null;
  /** What is in it ("Main body"); none on papers made before 25 Nov 2026. */
  contents?: string | null;
  /** The shipment that takes it; empty: not given to one yet. */
  shipmentId?: string | null;
  /** Inside another package of the order (a mixed pallet): that package's number; no count, size or weight of its own. */
  inPackage?: string | null;
}

export interface LinePacking {
  packages: number | null;
  packageType: string | null;
  netWeightKg: string | null;
  grossWeightKg: string | null;
  cbm: string | null;
  /** Case by case (what the totals above add up); versions printed before 25 Nov 2026 have none. */
  cases?: LineCase[];
}

/** A line of GET /orders/:id: goods (received from the supplier, packed) or a charge. */
export interface OrderLineView {
  id: string;
  /** "1", "2", "2.1" (a part of item 2). */
  no: string;
  type: LineType;
  description: string;
  model: string | null;
  quantity: string;
  unit: string;
  unitPrice: string;
  lineTotal: string;
  /** The supplier it was quoted from, when known. */
  supplier: { id: string; name: string } | null;
  /** The papers' customs side: the customer's and China's HS codes (China's empty: the same), the item in Chinese and who wrote it. */
  customs: { hsCode: string | null; hsCodeCn: string | null; descriptionZh: string | null; zhBy: "machine" | "staff" | null };
  receivedQty: string;
  receivedOn: string | null;
  packing: LinePacking;
  /** What reached the customer; null when Delivery & SAT is off for the company. */
  delivered: { qty: string; condition: LineCondition | null; note: string | null } | null;
  /** The supplier's price it was bought at; null for people who do not see supplier prices (or not known). */
  supplierPrice: { unitPrice: string; taxRate: string; taxIncluded: boolean; currency: string | null } | null;
}

/** The goods side of GET /orders/:id: what came in from the supplier and the packing list. */
export interface OrderGoodsView {
  /** Goods lines, and how many came in complete. */
  lines: number;
  received: number;
  allReceived: boolean;
  /** Lines with some received, not all. */
  started?: number;
  /** Lines still short, e.g. "Maize sheller: 60 of 100 pcs". */
  short: string[];
  packed: boolean;
  packedAt: string | null;
  containerNo: string | null;
  /** As booked ("1 × 20GP"), until the number is known. */
  containerType?: string | null;
  shippingMarks: string | null;
  totals: { packages: number; netWeightKg: string; grossWeightKg: string; cbm: string };
}

export type PaymentStatus = "unpaid" | "partly_paid" | "deposit_paid" | "paid" | "overpaid";

/** GET /orders/:id/payments */
export interface PaymentsView {
  currency: string;
  total: string;
  /** Expenses charged to the customer (part of due). */
  charged: string;
  received: string;
  due: string;
  depositDue: string;
  status: PaymentStatus;
  /** The customer's credit in the order's currency, and whether it can pay this order now. */
  credit: { amount: string; canUse: boolean };
  payments: {
    id: string;
    kind: PaymentKind;
    amount: string;
    bankCharges: string;
    currency: string;
    /** What really arrived, in its currency, and the rate (units per one of the order's currency). */
    receivedAmount: string;
    receivedCurrency: string;
    rate: number;
    paidByName: string | null;
    /** Part of one transfer over several orders (and credit). */
    receiptId: string | null;
    paidOn: string;
    method: PaymentMethod;
    reference: string | null;
    note: string | null;
    account: { id: string; name: string } | null;
    /** Amount plus bank charges: what it settles. */
    counts: string;
    recordedBy: { id: string; name: string } | null;
    recordedAt: string;
    /** When its entry last changed: Change sends it back, so a change never overwrites someone else's. */
    updatedAt: string;
    /** Received so far and still due once it counted (null when removed). */
    after: { received: string; due: string } | null;
    /** A photo or PDF proving it (bank slip, transfer screenshot). */
    file: AttachedFileInfo | null;
    voided: { at: string; reason: string | null } | null;
  }[];
}

/* ---------------------------------------------------------------- printed documents */

/**
 * Kebo's letterhead as it was when the document was sent (the company settings).
 * Snapshots imported from the old system may lack any field, so all but the name are optional.
 */
export interface CompanySnapshot {
  name: string;
  nameLocal?: string | null;
  address?: string | null;
  /** The address in Chinese (printed under the English in English + 中文). */
  addressLocal?: string | null;
  phone?: string | null;
  email?: string | null;
  email2?: string | null;
  website?: string | null;
  taxNo?: string | null;
  bankDetails?: string | null;
  invoiceFooter?: string | null;
  /** The company stamp as a data URL (printed on the proforma). */
  stamp?: string | null;
}

/** The customer as it was when the document was sent (imported snapshots may lack fields). */
export interface CustomerSnapshot {
  name: string;
  country?: string | null;
  address?: string | null;
  taxNo?: string | null;
  regNo?: string | null;
  contact?: { name?: string | null; email?: string | null; phone?: string | null } | null;
  /** Over the name: "Prepared for" unless said ("Received from", "Paid to"). */
  label?: string | null;
}

/** One version of the proforma or the packing list (final: printed exactly as it was made). */
export interface OrderDocumentVersion {
  id: string;
  version: number;
  status: "draft" | "final";
  number: string;
  madeAt: string;
  finalAt: string | null;
  /** Snapshotted afterwards from the data (issued before snapshots were kept). */
  rebuiltOn: string | null;
}

/**
 * GET /orders/:id/documents/:kind?v= — a final version as it was made (the proforma once issued, the
 * packing list once shipped), else made from the order now.
 */
export interface OrderDocument {
  kind: OrderDocumentKind;
  title: string;
  /** null: a proforma not issued yet (a draft). */
  number: string | null;
  draft: boolean;
  /** Printed exactly as it was made final. */
  final: boolean;
  /** "DRAFT" (a next version, or a packing list not filled in), "CANCELLED", or none. */
  watermark: string | null;
  paper: OrderDocumentVersion | null;
  versions: OrderDocumentVersion[];
  rebuiltOn: string | null;
  date: string;
  company: CompanySnapshot;
  customer: CustomerSnapshot;
  order: {
    id: string;
    refNo: string;
    stage: OrderStage;
    status: OrderStatus;
    orderedOn: string;
    shipBy: string | null;
    readyOn: string | null;
    shippedOn: string | null;
    blNo: string | null;
    incoterm: Incoterm;
    incotermPlace: string | null;
    quotation: string;
    documentTitle: string | null;
    portOfDischarge: string | null;
    leadTime: string | null;
    /** The warranty agreed, as papers print it. */
    warranty?: string | null;
    /** The customer's own order number. */
    customerRef?: string | null;
    /** The proforma's number once issued (the packing list names it as its invoice). */
    proformaNo?: string | null;
  };
  /** Packing list versions made since the shipment is the one place: its ports as printed (older ones: none). */
  shipment?: { mode: ShipMode; portOfLoading: string | null; portOfDischarge: string | null } | null;
  paymentTerms: string;
  /** "Our usual payment is made by 30% Advance deposit and 70% before shipment." */
  paymentSentence: string;
  /** Shipper, buyer, the bank by the route and the shipping, under the title (versions made before 25 Nov 2026: none). */
  details?: PaperDetails | null;
  /** The packing list's "Payment:" line ("100% irrevocable LC at sight (LC No. …) Ref. No. …"). */
  paymentLine?: string | null;
  currency: string;
  showPrices: boolean;
  lines: {
    /** "1", "2", "2.1" */
    no: string;
    type: LineType;
    description: string;
    /** The item in Chinese (under the English in English + 中文); versions made before 25 Nov 2026 have none. */
    descriptionZh?: string | null;
    model: string | null;
    quantity: string;
    unit: string;
    unitPrice: string | null;
    lineTotal: string | null;
    /** Internal copy, for people who may see supplier costs: one unit's cost in the order currency. */
    unitCost?: string | null;
    /** Packing list only. */
    packing: LinePacking | null;
  }[];
  /** Packing list only: whether it is filled in, the container, the marks and the totals. */
  packing: {
    done: boolean;
    containerNo: string | null;
    shippingMarks: string | null;
    totals: { packages: number; netWeightKg: string; grossWeightKg: string; cbm: string };
  } | null;
  totals: {
    subtotal: string;
    discount: string;
    total: string;
    deposit: string;
    depositPercent: number;
    /** Expenses charged to the customer (part of due). */
    charged: string;
    received: string;
    due: string;
  } | null;
  /** The quotation's own payment and delivery terms (free text). */
  paymentTermsText: string | null;
  deliveryTermsText: string | null;
  bankDetails: string | null;
  /** Every payment received (the internal copy lists them; the customer's copy only the total). */
  payments: { paidOn: string; kind: string; amount: string; bankCharges: string; currency: string; reference: string | null }[];
  notes: string | null;
  footer: string | null;
}

export interface DocLine {
  id: string;
  /** "1", "2", "2.1" */
  no: string;
  type: LineType;
  description: string;
  model: string | null;
  quantity: string;
  unit: string;
  unitPrice: string;
  lineTotal: string;
  /** For people who may see supplier costs. */
  unitCost?: string | null;
}

/** GET /revisions/:id (printing a quotation). */
export interface RevisionDoc {
  quotation: { id: string; refNo: string; letter: string; inquiryId: string };
  id: string;
  number: number;
  status: RevisionStatus;
  currency: string;
  incoterm: Incoterm;
  incotermPlace: string | null;
  /** Where the goods go (printed as the port of discharge). */
  portOfDischarge?: string | null;
  depositPercent: number;
  balanceTerms: BalanceTerms;
  /** The payment as parts (an older quotation's deposit and balance): its payment sentence is made from them. */
  paymentParts?: TermPart[];
  leadTime: string | null;
  validUntil: string;
  subtotal: string;
  discount: string;
  total: string;
  /** Printed under the payment (beyond the deposit and balance). */
  paymentTerms: string | null;
  /** Printed under the delivery (packing, inspection…). */
  deliveryTerms: string | null;
  /** The warranty's words: what it covers with its months, or an older quotation's whole warranty line. */
  warranty: string | null;
  warrantyMonths?: number | null;
  warrantyFrom?: string | null;
  notes: string | null;
  sentOn: string | null;
  customerSnapshot: CustomerSnapshot | null;
  companySnapshot: CompanySnapshot | null;
  createdAt: string;
  /** The options A, B… (one when there is no choice); once accepted, one is "accepted" and the others "not_chosen". */
  options: {
    id: string;
    letter: string;
    status: "open" | "accepted" | "not_chosen";
    supplier: { id: string; name: string } | null;
    leadTime: string | null;
    subtotal: string;
    discount: string;
    total: string;
    lines: DocLine[];
    /** For people who may see supplier costs. */
    costing?: {
      cost: string;
      sales: string;
      profit: string;
      marginPercent: number | null;
      uncostedLines: number;
      costMinor: number;
      /** Part of the cost: freight and the like to reach the basis we sell on. */
      extraCostMinor: number;
      extraCost: string;
    } | null;
    supplierBasis?: Incoterm | null;
    supplierBasisPlace?: string | null;
  }[];
}

/** For documents not yet sent (no snapshot yet): the customer as it is now. */
export interface CustomerNow {
  id: string;
  name: string;
  country: string;
  address: string | null;
  taxNo: string | null;
  regNo?: string | null;
  contacts: { id: string; name: string; email: string | null; phone: string | null; whatsapp: string | null; isPrimary: boolean }[];
}
