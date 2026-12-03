import type { ISODate } from "@kebo/utils";
import type { BankContractStatus, BankStepKind, OrderDocumentKind, PaymentRoute, ShipMode, ShipmentStatus } from "../enums";
import type { Tone } from "../labels";
import type { LcCheck } from "./money-route";
import { DEFAULT_DATE_FORMAT, daysBetween, formatDayMonth, type DateFormat } from "@kebo/utils";
import { documentDone, FLOW_STEP_LABEL, FLOW_STEPS, PAYMENT_ROUTE_LABEL, type FlowStep } from "./flow";
import { STORED, withOldKeys } from "../stored-values";
import { documentsInUse } from "./papers";
import { shipmentIn, shipmentLeft } from "./progress";

/**
 * The order without checklists: an order's page is nine tabs, and each stage is
 * small sections. A section shows its values read-only, one word for where it
 * stands (read from its own data), its own files, and Edit (a window with only
 * that section's fields). Nothing is ticked and no tab waits for another.
 *
 * This file is the list of tabs and sections (the API, the web and the phone
 * app share it) and the words worked out from the order's facts.
 */

export const ORDER_TABS = ["overview", "payment", "supplier", "production", "shipping", "delivery", "documents", "costs", "history"] as const;
export type OrderTab = (typeof ORDER_TABS)[number];

export const ORDER_TAB_LABEL: Record<OrderTab, string> = withOldKeys({
  overview: "Overview",
  payment: "Payment",
  supplier: "Purchase order",
  production: "Production",
  shipping: "Shipping",
  delivery: "Delivery & SAT",
  documents: "Documents",
  costs: "Costs",
  history: "History",
}, STORED.word);

/** The six stages among the tabs, in the tabs' order (Delivery & SAT comes before Documents). */
export const ORDER_FLOW_STAGES = ["payment", "supplier", "production", "shipping", "delivery", "documents"] as const satisfies readonly FlowStep[];

/**
 * Every section that can hold files, with the tab it is on. A file added in a
 * section's window is kept with this key (Attachment.section) and with the
 * section's stage (Attachment.step), so the old lists by stage keep working.
 */
export const ORDER_SECTIONS = [
  "order",
  "payment_plan",
  "payments",
  "bank_contract",
  "lc",
  "purchase_order",
  "supplier_payments",
  "ready_date",
  "fat",
  "goods",
  "booking",
  "container",
  "vessel",
  "packing",
  "freight",
  "arrival",
  "advice",
  "delivery",
  "sat",
  "claims",
  "originals",
  "bank_steps",
  "expenses",
] as const;
export type OrderSection = (typeof ORDER_SECTIONS)[number];

export const ORDER_SECTION_LABEL: Record<OrderSection, string> = withOldKeys({
  order: "The order",
  payment_plan: "Payment plan",
  payments: "Payments received",
  bank_contract: "The bank contract",
  lc: "The letter of credit",
  purchase_order: "Purchase order",
  supplier_payments: "Payments made",
  ready_date: "Ready date",
  fat: "Factory test (FAT)",
  goods: "Goods from the supplier",
  booking: "Booking",
  container: "Container and loading",
  vessel: "Vessel and bill of lading",
  packing: "Packing",
  freight: "Freight and insurance",
  arrival: "Arrival and customs",
  advice: "Shipping advice",
  delivery: "Delivery",
  sat: "Installation and SAT",
  claims: "Claims",
  originals: "Originals to the customer",
  bank_steps: "The bank's steps",
  expenses: "Expenses",
}, STORED.section);

/** The tab a section is on. */
export const ORDER_SECTION_TAB: Record<OrderSection, OrderTab> = withOldKeys({
  order: "overview",
  payment_plan: "payment",
  payments: "payment",
  bank_contract: "payment",
  lc: "payment",
  purchase_order: "supplier",
  supplier_payments: "supplier",
  ready_date: "production",
  fat: "production",
  goods: "production",
  booking: "shipping",
  container: "shipping",
  vessel: "shipping",
  packing: "shipping",
  freight: "shipping",
  arrival: "shipping",
  advice: "shipping",
  delivery: "delivery",
  sat: "delivery",
  claims: "delivery",
  originals: "documents",
  bank_steps: "documents",
  expenses: "costs",
}, STORED.section);

/** The stage a section's files are kept under (null: the order itself, or its costs). */
export function sectionStep(section: OrderSection): FlowStep | null {
  const tab = ORDER_SECTION_TAB[section];
  return (FLOW_STEPS as readonly string[]).includes(tab) ? (tab as FlowStep) : null;
}

export const isOrderSection = (v: unknown): v is OrderSection => typeof v === "string" && (ORDER_SECTIONS as readonly string[]).includes(v);

/** How a factory test ended. */
export const FAT_RESULTS = ["passed", "passed_with_remarks", "failed"] as const;
export type FatResult = (typeof FAT_RESULTS)[number];
export const FAT_RESULT_LABEL: Record<FatResult, string> = { passed: "Passed", passed_with_remarks: "Passed with remarks", failed: "Failed" };
export const FAT_RESULT_TONE: Record<FatResult, Tone> = { passed: "ok", passed_with_remarks: "warn", failed: "bad" };

/** How the freight is paid. */
export const FREIGHT_TERMS = ["prepaid", "collect"] as const;
export type FreightTerms = (typeof FREIGHT_TERMS)[number];
export const FREIGHT_TERMS_LABEL: Record<FreightTerms, string> = { prepaid: "Prepaid", collect: "Collect" };

/** Who bears a claim. */
export const CLAIM_BEARERS = ["supplier", "us", "customer"] as const;
export type ClaimBearer = (typeof CLAIM_BEARERS)[number];
export const CLAIM_BEARER_LABEL: Record<ClaimBearer, string> = withOldKeys({ supplier: "The supplier", us: "We do", customer: "The customer" }, STORED.bearer);

/** What is stored about one order, gathered once: every section's word is read from it. Dates are YYYY-MM-DD. */
export interface StoredFacts {
  currency: string;
  route: PaymentRoute | null;
  /** The ship mode of the first shipment (sea when none). */
  shipMode: ShipMode | null;
  bankContract: {
    status: BankContractStatus;
    number: string | null;
    amount: string | null;
    currency: string | null;
    openedOn: ISODate | null;
  } | null;
  /** Deposit percent of the order (0: none). */
  depositPercent: number;
  depositIn: boolean;
  /** When the payments reached the deposit, and the deposit amount ("18900.00"). */
  depositOn: ISODate | null;
  deposit: string;
  /** Still due from the customer ("0.00": paid in full). */
  due: string;
  /** Received so far ("1720.79"), so a part paid is not "nothing in" (optional: older callers). */
  received?: string;
  paidInFullOn: ISODate | null;
  supplierOrderedOn: ISODate | null;
  /** The supplier's own number for our order. */
  supplierOrderNo?: string | null;
  /**
   * Money owed to the suppliers, or null when the person may not see supplier money; `plan`: its payment
   * plan's parts (advance when ordered, balance on the ready date) with where each stands.
   */
  suppliers:
    | {
        name: string;
        currency: string;
        owed: string;
        paid: string;
        toPay: string;
        plan?: { label: string; dueRule: string; due: ISODate | null; open: string; status: string }[];
      }[]
    | null;
  /** An LC order: the LC checked against the order (amount, currency, ship-by, expiry); null otherwise. */
  lcChecks?: LcCheck[] | null;
  /** The route is still the one the quotation's terms implied (the order started on it). */
  routeFromQuotation?: boolean;
  /** The order's ready date: the latest of its suppliers', once each has given one. */
  readyOn: ISODate | null;
  /** Each supplier's own ready date (one per supplier; one row, supplier null, when the lines name none). */
  readyBy?: { supplier: string | null; readyOn: ISODate | null }[];
  goods: { lines: number; received: number };
  packedAt: ISODate | null;
  packing: { packages: number; grossKg: string | null; cbm: string | null } | null;
  /** The order's shipments in their order (shipmentsInOrder): Shipment 1, the primary, first. */
  shipments: {
    status: ShipmentStatus;
    mode: ShipMode;
    forwarder: string | null;
    bookingNo: string | null;
    containerNo: string | null;
    sealNo?: string | null;
    loadedOn?: ISODate | null;
    vessel: string | null;
    blNo: string | null;
    etd: ISODate | null;
    eta: ISODate | null;
    departedOn: ISODate | null;
    arrivedOn: ISODate | null;
    portOfDischarge: string | null;
  }[];
  /** Shipped on (the earliest day a shipment left) and Shipment 1's B/L — the one "Shipped" item when the shipping module is off. */
  shippedOn: ISODate | null;
  blNo: string | null;
  proforma: { number: string; issuedOn: ISODate | null } | null;
  documents: { kind: OrderDocumentKind; status: "missing" | "draft" | "ready" | "elsewhere"; number: string | null; issuedOn: ISODate | null }[];
  bankSteps: { step: BankStepKind; doneOn: ISODate; reference: string | null }[];
  deliveredOn: ISODate | null;
  satDoneOn: ISODate | null;
  satSignedBy: string | null;
  claims: { open: number; total: number };
  closedOn: ISODate | null;
  /** Settings › Papers we use: the papers the company switched off (left out unless done). */
  papersOff?: readonly string[];
}

/** The steps the order has: the five core ones, and Delivery & SAT with its module. */
export function orderSteps(features: readonly string[] | null): FlowStep[] {
  const on = (f: string) => !features || features.includes(f);
  return FLOW_STEPS.filter((s) => s !== "delivery" || on("delivery_sat"));
}

/** The order's facts the words are read from: the stored facts, plus what the sections added. */
export interface SectionFacts extends StoredFacts {
  /** Our promise to the customer. */
  shipBy?: ISODate | null;
  /** Each supplier's test: planned, done, how it went. */
  fat?: { supplier: string | null; plannedOn: ISODate | null; doneOn: ISODate | null; result: FatResult | null }[];
}

/**
 * A day without its year, for a word on a tab, written the company's way: "05 Dec", "05/12", "12/05", "12-05".
 * The format is required: a page writes days with the web's own dayMonth (lib/format), which knows the company's.
 */
export function dayMonth(d: ISODate, dates: DateFormat): string {
  return formatDayMonth(d, { zone: "UTC", date: dates, time: "24h" });
}

export interface StageWord {
  /** On the Overview's "Where it stands": "Deposit in", "Ready 5 Dec". */
  word: string;
  tone: Tone;
  /** Beside the tab's name, small: "deposit in", "ready 5 Dec" ("" when there is nothing to say yet). */
  tab: string;
}

const OPEN_AT_BANK = ["opened", "amended", "documents_presented"];
const latest = (days: (ISODate | null | undefined)[]): ISODate | null => days.filter((d): d is ISODate => !!d).sort().at(-1) ?? null;
const earliest = (days: (ISODate | null | undefined)[]): ISODate | null => days.filter((d): d is ISODate => !!d).sort()[0] ?? null;

/**
 * Where each stage stands, in one word, read from what is stored. The same
 * word on the Overview, on the tab and in the reminders; never typed.
 */
export function stageWords(f: SectionFacts, today: ISODate, dates: DateFormat = DEFAULT_DATE_FORMAT): Record<(typeof ORDER_FLOW_STAGES)[number], StageWord> {
  const day = (d: ISODate) => dayMonth(d, dates);
  // Payment: the money in, then the bank's paper for the routes that have one.
  const paid = Number(f.due) === 0 && !!f.paidInFullOn;
  const atBank = f.route !== "informal" && f.route !== null && !!f.bankContract && OPEN_AT_BANK.includes(f.bankContract.status);
  const bankName = f.route === "letter_of_credit" ? "LC" : "Contract";
  const payment: StageWord = paid
    ? { word: "Paid in full", tone: "ok", tab: "paid in full" }
    : atBank
      ? { word: `${bankName} open`, tone: "info", tab: `${bankName === "LC" ? "LC" : "contract"} open` }
      : f.depositIn && f.depositPercent > 0
        ? { word: "Deposit in", tone: "ok", tab: "deposit in" }
        : Number(f.received ?? 0) > 0
          ? { word: "Part paid", tone: "warn", tab: "part paid" }
          : { word: "Nothing in", tone: "warn", tab: "nothing in" };

  // Supplier order: sent, then paid (the money only for people who may see it).
  const supplierPaid = !!f.suppliers?.length && f.suppliers.every((x) => Number(x.toPay) === 0 && Number(x.paid) > 0);
  const supplier: StageWord = !f.supplierOrderedOn
    ? { word: "Not sent", tone: "neutral", tab: "not sent" }
    : supplierPaid
      ? { word: "Paid", tone: "ok", tab: "paid" }
      : { word: "PO sent", tone: "ok", tab: "PO sent" };

  // Production: the ready date, until the goods are in.
  const received = f.goods.lines > 0 && f.goods.received >= f.goods.lines;
  const production: StageWord = received
    ? { word: "Received", tone: "ok", tab: "received" }
    : f.readyOn
      ? { word: `Ready ${day(f.readyOn)}`, tone: f.readyOn < today ? "bad" : "warn", tab: `ready ${day(f.readyOn)}` }
      : { word: "Not started", tone: "neutral", tab: "" };

  // Shipping: booked, left, arrived (every shipment in for "arrived").
  const ships = f.shipments;
  const sea = (f.shipMode ?? "sea") === "sea";
  const leftOn = earliest(ships.map((s) => s.departedOn));
  const arrivedOn = latest(ships.map((s) => s.arrivedOn));
  const shipping: StageWord =
    ships.length > 0 && ships.every((s) => shipmentIn(s.status))
      ? { word: arrivedOn ? `Arrived ${day(arrivedOn)}` : "Arrived", tone: "ok", tab: "arrived" }
      : ships.some((s) => shipmentLeft(s.status))
        ? { word: `${sea ? "Sailed" : "Left"}${leftOn ? ` ${day(leftOn)}` : ""}`, tone: "info", tab: sea ? "sailed" : "left" }
        : ships.some((s) => !!s.bookingNo || !!s.forwarder)
          ? { word: "Booked", tone: "info", tab: "booked" }
          : { word: "Not booked", tone: "neutral", tab: "" };

  // Delivery & SAT.
  const delivery: StageWord = f.satDoneOn
    ? { word: `SAT signed ${day(f.satDoneOn)}`, tone: "ok", tab: "signed off" }
    : f.deliveredOn
      ? { word: `Delivered ${day(f.deliveredOn)}`, tone: "ok", tab: "delivered" }
      : { word: "Not yet", tone: "neutral", tab: "" };

  // Documents: how many of the order's papers are ready. The papers the route and the ship mode ask for
  // (a switched-off one only when it was made anyway), the proforma, and any paper added by hand.
  const done = (kind: string) => f.documents.some((d) => d.kind === kind && documentDone(d.status));
  const asked = documentsInUse(f.route, f.shipMode, f.papersOff, done).filter((k) => k !== "proforma_invoice");
  const extra = f.documents.filter((d) => d.kind !== "proforma_invoice" && !asked.includes(d.kind));
  const total = asked.length + 1 + extra.length;
  const ready = asked.filter(done).length + (f.proforma || done("proforma_invoice") ? 1 : 0) + extra.filter((d) => documentDone(d.status)).length;
  const documents: StageWord = { word: `${ready} of ${total} documents`, tone: ready >= total ? "ok" : "neutral", tab: `${ready} of ${total}` };

  return { payment, supplier, production, shipping, delivery, documents };
}

const amount = (currency: string | null | undefined, value: string | null | undefined) => {
  const n = Number(value ?? 0);
  return `${currency ?? ""} ${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`.trim();
};
const join = (...parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(" · ");
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const list = (names: string[]) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** A paper's short name inside a sentence. */
const PAPER_SHORT: Record<OrderDocumentKind, string> = {
  bill_of_lading: "B/L",
  airway_bill: "AWB",
  packing_list: "packing list",
  commercial_invoice: "invoice",
  proforma_invoice: "proforma",
  sales_contract: "sales contract",
  certificate_of_origin: "origin",
  insurance: "insurance",
  inspection: "inspection",
  other: "other document",
};

export interface StageStand extends StageWord {
  stage: (typeof ORDER_FLOW_STAGES)[number];
  label: string;
  /** One sentence of facts: "Sino-Africa Logistics · SAL-88213 · sails 14 Dec". */
  fact: string;
  /** What is still empty, as a reminder (never a block): "container, B/L empty". */
  missing: string;
}

/**
 * The Overview's "Where it stands": one line per stage, in the tabs' order —
 * its word, a sentence of facts, and what is still empty.
 */
export function stageStands(f: SectionFacts, today: ISODate, dates: DateFormat = DEFAULT_DATE_FORMAT): StageStand[] {
  const day = (d: ISODate) => dayMonth(d, dates);
  const w = stageWords(f, today, dates);
  const cur = f.currency;

  // Payment
  const route = f.route ? PAYMENT_ROUTE_LABEL[f.route] : "Route not chosen";
  const through = f.route === "letter_of_credit" ? " through the LC" : f.route === "bank_contract" ? " through the banks" : "";
  const paid = Number(f.due) === 0 && !!f.paidInFullOn;
  const payment = paid
    ? join(f.depositPercent > 0 && f.depositOn ? `Deposit ${day(f.depositOn)}` : null, `paid in full ${day(f.paidInFullOn!)}`)
    : f.depositIn && f.depositPercent > 0
      ? join(route, `${f.depositPercent}% ${amount(cur, f.deposit)} in${f.depositOn ? ` on ${day(f.depositOn)}` : ""}`, `balance ${amount(cur, f.due)}${through}`)
      : join(
          route,
          Number(f.received ?? 0) > 0 ? `${amount(cur, f.received!)} in so far` : null,
          f.depositPercent > 0 ? `deposit ${f.depositPercent}% ${amount(cur, f.deposit)} to come` : `${amount(cur, f.due)} to come${through}`,
        );

  // Supplier order
  const fac = f.suppliers ?? [];
  const names = list(fac.map((x) => x.name));
  const supplier = !f.supplierOrderedOn
    ? join(names || "Not ordered from the supplier yet", fac.length === 1 ? amount(fac[0]!.currency, fac[0]!.owed) : null)
    : join(
        names,
        `ordered ${day(f.supplierOrderedOn)}`,
        f.supplierOrderNo ? `their no. ${f.supplierOrderNo}` : null,
        fac.length === 1 ? (Number(fac[0]!.toPay) === 0 ? `${amount(fac[0]!.currency, fac[0]!.paid)} paid` : `${amount(fac[0]!.currency, fac[0]!.paid)} paid of ${amount(fac[0]!.currency, fac[0]!.owed)}`) : null,
      );

  // Production
  const received = f.goods.lines > 0 && f.goods.received >= f.goods.lines;
  const test = (f.fat ?? []).find((t) => t.doneOn || t.plannedOn);
  const fat = test?.doneOn
    ? `factory test ${test.result ? FAT_RESULT_LABEL[test.result].toLowerCase() : "done"} ${day(test.doneOn)}`
    : test?.plannedOn
      ? `factory test planned ${day(test.plannedOn)}`
      : null;
  const left = f.readyOn ? daysBetween(today, f.readyOn) : 0;
  const goods = f.goods.lines > 0 && f.goods.received > 0 ? `${f.goods.received} of ${many(f.goods.lines, "item")} received` : null;
  const production = received
    ? join(f.readyOn ? `Ready ${day(f.readyOn)}` : null, fat, `${f.goods.received} of ${many(f.goods.lines, "item")} received`)
    : f.readyOn
      ? join(left > 0 ? `${many(left, "day")} left` : left === 0 ? "ready today" : `${many(-left, "day")} late`, fat, goods)
      : join("No ready date yet", fat);
  const productionMissing = !received && f.readyOn && left < 0 ? "goods not received" : "";

  // Shipping (the first shipment speaks; more are counted)
  const sh = f.shipments[0];
  const shipping = !sh || !(sh.forwarder || sh.bookingNo || sh.departedOn)
    ? f.shipBy
      ? `Ship by ${day(f.shipBy)}`
      : "Nothing booked yet"
    : join(
        sh.forwarder,
        sh.bookingNo,
        sh.vessel,
        sh.blNo ? `B/L ${sh.blNo}` : null,
        sh.departedOn ? `${sh.mode === "sea" ? "sailed" : "left"} ${day(sh.departedOn)}` : sh.etd ? `${sh.mode === "sea" ? "sails" : "leaves"} ${day(sh.etd)}` : null,
        sh.arrivedOn ? `arrived ${day(sh.arrivedOn)}` : sh.eta ? `arrives ${day(sh.eta)}` : null,
        f.shipments.length > 1 ? `${f.shipments.length} shipments` : null,
      );
  const empty = sh && (sh.forwarder || sh.bookingNo) && !sh.arrivedOn ? [!sh.containerNo && sh.mode === "sea" ? "container" : null, !sh.blNo ? (sh.mode === "air" ? "AWB" : "B/L") : null].filter(Boolean) : [];
  const shippingMissing = empty.length ? `${empty.join(", ")} empty` : "";

  // Delivery & SAT
  const delivery =
    join(
      f.deliveredOn ? `Delivered ${day(f.deliveredOn)}` : null,
      f.satDoneOn ? `SAT signed ${day(f.satDoneOn)}${f.satSignedBy ? ` by ${f.satSignedBy}` : ""}` : null,
      f.claims.open ? `${many(f.claims.open, "open claim")}` : f.claims.total ? `${many(f.claims.total, "claim")} settled` : null,
    ) || "After arrival";
  const deliveryMissing = f.deliveredOn && !f.satDoneOn ? "SAT not signed" : "";

  // Documents
  const done = (kind: string) => f.documents.some((d) => d.kind === kind && documentDone(d.status));
  const asked = documentsInUse(f.route, f.shipMode, f.papersOff, done).filter((k) => k !== "proforma_invoice");
  const hasProforma = !!f.proforma || done("proforma_invoice");
  const made = [...(hasProforma ? ["proforma"] : []), ...asked.filter(done).map((k) => PAPER_SHORT[k])];
  const toCome = [...(hasProforma ? [] : ["proforma"]), ...asked.filter((k) => !done(k)).map((k) => PAPER_SHORT[k])];
  const sentence = list(made);
  const documents = made.length ? `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)} ready` : "No document yet";
  const documentsMissing = toCome.length ? (toCome.length <= 3 ? `${toCome.join(", ")} to come` : `${toCome.length} to come`) : "";

  const row = (stage: (typeof ORDER_FLOW_STAGES)[number], fact: string, missing = ""): StageStand => ({ stage, label: ORDER_TAB_LABEL[stage], ...w[stage], fact, missing });
  return [
    row("payment", payment),
    row("supplier", supplier),
    row("production", production, productionMissing),
    row("shipping", shipping, shippingMissing),
    row("delivery", delivery, deliveryMissing),
    row("documents", documents, documentsMissing),
  ];
}

/** What the sections' reminders read (an order's whole facts fit). */
export interface SectionReminderFacts {
  closedOn?: ISODate | null;
  readyOn: ISODate | null;
  goods: { lines: number; received: number };
  fat?: SectionFacts["fat"];
  shipments: { status: string; departedOn: ISODate | null }[];
  shipBy?: ISODate | null;
}

/** A reminder read from the sections: what is late, on which tab. */
export interface SectionReminder {
  key: "goods_late" | "fat_late" | "ship_late";
  tab: OrderTab;
  /** The day it was due. */
  due: ISODate;
  text: string;
}

/**
 * What the sections say is late (the checklist's due dates are gone): the
 * ready date passed and the goods are not all in; a factory test planned and
 * not done; our ship-by date passed and nothing has left.
 */
export function sectionReminders(f: SectionReminderFacts, today: ISODate, dates: DateFormat = DEFAULT_DATE_FORMAT): SectionReminder[] {
  const day = (d: ISODate) => dayMonth(d, dates);
  const out: SectionReminder[] = [];
  if (f.closedOn) return out;
  const received = f.goods.lines > 0 && f.goods.received >= f.goods.lines;
  if (f.readyOn && f.readyOn < today && !received && f.goods.lines > 0)
    out.push({ key: "goods_late", tab: "production", due: f.readyOn, text: `Goods were to be ready ${day(f.readyOn)}: ${f.goods.received} of ${f.goods.lines} received` });
  for (const t of f.fat ?? []) {
    if (t.plannedOn && !t.doneOn && t.plannedOn < today)
      out.push({ key: "fat_late", tab: "production", due: t.plannedOn, text: `Factory test planned ${day(t.plannedOn)}${t.supplier ? ` at ${t.supplier}` : ""}: no result yet` });
  }
  const left = f.shipments.some((s) => shipmentLeft(s.status));
  if (f.shipBy && f.shipBy < today && !left) out.push({ key: "ship_late", tab: "shipping", due: f.shipBy, text: `Ship by ${day(f.shipBy)} has passed: nothing has left yet` });
  return out;
}

/* ---------------------------------------------------------------- history per stage */

/** A card key without its record ("shipment:<id>" → "shipment"). */
const cardKey = (card: string) => card.split(":")[0]!;

/** The cards that count their edits: how each reads in the history, and the order step it belongs to. */
export const EDIT_CARDS: Record<string, { label: string; step?: FlowStep }> = {
  needs: { label: "Items" },
  /** The inquiry's boxes (design rules 18 Nov): what changed in Customer and Details, each with its reason. */
  "request.customer": { label: "Customer" },
  "request.details": { label: "Details" },
  lines: { label: "Offer items" },
  /** A supplier offer's boxes (design 18 Nov): what changed in each part, with its reason. */
  "offer.supplier": { label: "Supplier" },
  "offer.prices": { label: "Prices" },
  "offer.terms": { label: "Delivery & payment" },
  "offer.conditions": { label: "Warranty & conditions" },
  supplier: { label: "Purchase order", step: "supplier" },
  production: { label: "Production", step: "production" },
  "lines.received": { label: "Items from the supplier", step: "production" },
  "lines.packing": { label: "Packing list", step: "shipping" },
  "packing.marks": { label: "Shipping marks", step: "shipping" },
  shipment: { label: "Shipment", step: "shipping" },
  shipping: { label: "Shipping", step: "shipping" },
  delivery: { label: "Delivery", step: "delivery" },
  "lines.delivered": { label: "Items delivered", step: "delivery" },
  "lines.customs": { label: "Names and HS codes", step: "documents" },
};
/** "Lines from the factory" for "lines.received"; the key itself when it is not a known card. */
export const editCardLabel = (card: string) => EDIT_CARDS[cardKey(STORED.editCard.read(card))]?.label ?? card;

/**
 * The stage a change in the order's history belongs to, for the history's
 * Stage column and filter. Null: the order as a whole.
 */
export function STEP_OF_ACTION(action: string, newValues?: unknown): FlowStep | null {
  const nv = (newValues && typeof newValues === "object" ? newValues : {}) as Record<string, unknown>;
  // History keeps what was saved: a step or card saved before R3 of the rename says "factory".
  const saved = typeof nv.step === "string" ? STORED.step.read(nv.step) : null;
  const step = saved && (FLOW_STEPS as readonly string[]).includes(saved) ? (saved as FlowStep) : null;
  // "checklist.": what was ticked before the order's sections; those entries keep their stage in the history.
  if (action.startsWith("checklist.") || action.startsWith("paper.") || action.startsWith("file.")) return step;
  if (action === "card.edit" || action === "card.first") return typeof nv.card === "string" ? (EDIT_CARDS[cardKey(STORED.editCard.read(nv.card))]?.step ?? null) : null;
  if (action.startsWith("expense")) return step;
  if (action.startsWith("payment_out")) return "supplier";
  if (action.startsWith("payment_") || action === "payment_plan") return "payment";
  switch (action) {
    case "flow.route":
    case "flow.bank_contract":
      return "payment";
    case "flow.supplier_order":
      return "supplier";
    case "goods_received":
    case "flow.production":
      return "production";
    case "packing_list":
    case "flow.shipment":
      return "shipping";
    case "flow.document":
    case "flow.bank_step":
    case "customs_names":
      return "documents";
    case "flow.delivery":
    case "delivered":
    case "flow.sat":
    case "flow.claim":
      return "delivery";
    case "update":
      if ("readyOn" in nv) return "production";
      if ("shippedOn" in nv || "blNo" in nv || "containerNo" in nv || "shippingMarks" in nv) return "shipping";
      if ("proformaNo" in nv) return "documents";
      return null;
    default:
      return null;
  }
}

/** Each step's page under /orders/:id. */
export const STEP_PATH: Record<FlowStep, string> = withOldKeys({
  payment: "payment",
  supplier: "supplier",
  production: "production",
  shipping: "shipping",
  documents: "documents",
  delivery: "delivery",
}, STORED.step);

/**
 * The address of an order's tab under /orders/:id: its key. A key from before R3 of the rename ("factory", in an
 * answer of the API of the day before, during a deploy) is the supplier step's. Every link to a tab goes through this.
 */
export const orderTabPath = (tab: string): string => (tab === "factory" ? STEP_PATH.supplier : tab);

export const stepLabel = (step: FlowStep) => FLOW_STEP_LABEL[step];
