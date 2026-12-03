import { asSupplierPayment, purchasesWithEntry, asPayment, decimalToMinor, fromDbDate, fromDbDateOrNull, livePartsWithEntry, type Prisma, routeOf } from "@kebo/database";
import { documentTotals, supplierUnitCostMinor, formatMinor, fromMinor, multiplyMinor, spreadPayments, toMinor } from "@kebo/money";
import {
  DELIVERY_CONDITION_LABEL,
  deliveryConditionOf,
  LINE_CONDITION_LABEL,
  ORDER_DOCUMENT_LABEL,
  PAYMENT_KIND_LABEL,
  PAYMENT_METHOD_LABEL,
  PAYMENT_ROUTE_SHORT,
  paperDateText,
  paperMoneyText,
  paperNumber,
  paperWordsText,
  countText,
  orderPaymentSentence,
  planStatus,
  SUPPLIER_DUE_RULE_LABEL,
  type SupplierDueRule,
  documentDone,
  documentsInUse,
  packingListNo,
  portsOf as portsOfOrder,
  shipByVsLc,
  SAT_RESULT_LABEL,
  SHIP_MODE_LABEL,
  leadWords,
  warrantyLine,
  type OrderDocumentKind,
  type PaperCell,
  type PaperCheck,
  type PaperColumn,
  type PaperDoc,
  type PaperFixField,
  type PaperKind,
  type PaperOptions,
  type LineCondition,
  type Settings,
  paperDetailsOf,
  hsFor,
  hsMismatch,
} from "@kebo/shared";
import type { ISODate } from "@kebo/utils";
import { orderLineNumbers } from "../orders/orders.service";
import { supplierPositionOf, fxOf, positionOf as orderPositionOf } from "../billing/api";
import { lcBalanceMinor, termsOf } from "../billing/api";
import { quotedTermsPrinted } from "../orders/order-docs";
import { SHIPMENT_ORDER, shipFacts } from "../orders/shipment-facts";
import { supplierReadyOf, readySelect } from "@kebo/database";
import { livePlanOfOrder } from "../billing/api";
import { startingPlan } from "../billing/api";
import { figuresOf, optionFigures } from "../quotations/revision-figures";
import { supplierAgreed, offerTermsSelect, poTermsSelect } from "../flow/supplier-terms";

/** Everything one order's papers are made from, read in one query. */
export const paperOrderInclude = {
  paymentTerms: true,
  lines: {
    orderBy: { sortOrder: "asc" },
    include: {
      quoteLine: {
        select: {
          requestedItemId: true,
          requestedItem: { select: { parentId: true } },
          supplierQuoteLineId: true,
          // The offer: the supplier's plan starts from its payment (its parts, else its advance %), and the PO
          // prints which offer it was, its delivery basis, lead time and warranty (design "terms that travel").
          supplierQuoteLine: {
            select: {
              parentId: true,
              supplierQuote: { select: { advancePercent: true, ...offerTermsSelect } },
            },
          },
        },
      },
      supplier: { select: { id: true, name: true, address: true } },
    },
  },
  // The accepted option's discount and lead time (the revision keeps no figures of its own).
  revision: { include: { quotation: { select: { refNo: true } }, ...optionFigures } },
  // What was agreed with each supplier, kept on its purchase order once sent (design "terms that travel").
  purchaseOrders: { select: { supplierId: true, number: true, ...poTermsSelect } },
  // Receipts are numbered when the payment is recorded (its allocation's receiptNo); listed in date order.
  allocations: livePartsWithEntry,
  receivables: { orderBy: { sortOrder: "asc" } },
  supplierPaid: purchasesWithEntry,
  payables: { orderBy: { sortOrder: "asc" } },
  // Charged to the customer (added to what they owe) or borne by a supplier (taken off what we owe it).
  expenses: {
    where: { voidedAt: null, borneBy: { in: ["customer", "supplier"] } },
    orderBy: [{ spentOn: "asc" }, { createdAt: "asc" }],
    select: { id: true, amount: true, currency: true, rate: true, borneBy: true, voidedAt: true, supplierId: true, description: true, spentOn: true },
  },
  bankContract: true,
  // Shipment 1 (the primary: the first made) first; the papers print it.
  shipments: { orderBy: SHIPMENT_ORDER },
  documents: {
    orderBy: [{ kind: "asc" }, { updatedAt: "asc" }],
    include: { attachment: { select: { id: true, fileName: true, deletedAt: true } } },
  },
  satChecks: { orderBy: { sortOrder: "asc" } },
  papers: { orderBy: [{ version: "asc" }] },
  delivery: { include: { satEngineer: { select: { name: true } } } },
  inquiry: { select: { id: true, contactId: true } },
  // Each supplier's ready date (its purchase order prints its own), and the papers' day at the customer's bank
  // (an LC's instalment is due from it): what the plan's dates are worked out from.
  ...readySelect,
  // Each supplier's ready date, and its factory test (the FAT report prints from it).
  suppliers: {
    select: {
      ...readySelect.suppliers.select,
      fatPlannedOn: true,
      fatDoneOn: true,
      fatResult: true,
      fatRemarks: true,
      fatAttendedBy: { select: { name: true } },
      supplier: { select: { name: true } },
    },
  },
  bankSteps: { where: { step: "customer_bank_received" }, select: { doneOn: true }, orderBy: { doneOn: "asc" } },
} satisfies Prisma.OrderInclude;

export type PaperOrder = Prisma.OrderGetPayload<{ include: typeof paperOrderInclude }>;

/** The party in the light-blue box. */
export type Party = PaperDoc["party"];

/** The customer's orders and payments, for the statement (only the orders the person may see). */
export interface StatementData {
  orders: { refNo: string; orderedOn: ISODate; currency: string; total: string; charged: string; received: string; due: string }[];
  /** `bankCharges`: borne on the way and counted as paid, so the list adds up to Received (review 24 Nov). */
  payments: { paidOn: ISODate; refNo: string; amount: string; bankCharges: string; currency: string }[];
}

export interface PaperCtx {
  o: PaperOrder;
  today: ISODate;
  settings: Settings;
  company: PaperDoc["company"];
  customer: Party;
  /** null: every module. */
  features: readonly string[] | null;
  options: PaperOptions;
  /** Which payment, plan item ("balance": the rest) or supplier. */
  ref: string;
  statement: StatementData | null;
  /** The paper's own number when it has one: a purchase order's PO-2026-0044 (purchase_orders), not one made from the order's. */
  number?: string | null;
  /** A payment request sent again: its revision (2, 3…) and the day the one before it was sent. */
  revision?: { n: number; replaces: ISODate } | null;
  /** Made from the order to look at, not kept (the Make window's preview): the HS column shows with the codes still missing. */
  preview?: boolean;
}

/** What a builder makes: the Make page's checks and the paper itself (title, number and company are added after). */
export interface Built {
  checks: PaperCheck[];
  doc: Omit<PaperDoc, "kind" | "title" | "numberLabel" | "number" | "company" | "party"> & { party?: Party };
  /** The "-n" of the number (the second receipt, the second supplier's order). */
  n?: number | null;
}

/* ---------------------------------------------------------------- small helpers */

const has = (c: PaperCtx, f: string) => !c.features || c.features.includes(f);
const money = (amount: string | number, currency: string): PaperCell => ({ money: Number(amount).toFixed(2), currency });
const qty = (q: Prisma.Decimal | string | number, unit?: string | null): PaperCell => ({ qty: String(Number(q.toString())), unit });
const date = (d: string | null | undefined): PaperCell => (d ? { date: d } : null);
const bullets = (text: string | null | undefined) =>
  (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\d+[.)]|[-•*])\s*/, "").trim())
    .filter(Boolean);
/**
 * The warranty the papers print: the one on this order's quotation (its months from a moment and what it
 * covers, or an older quotation's words), else the company's usual one (Settings).
 */
const warrantyOf = (c: PaperCtx) => {
  const own = agreedOf(c.o).warranty;
  return own ? (/^warranty/i.test(own) ? own : `Warranty: ${own}`) : c.settings.sales.warrantyTerms;
};

function check(
  key: string,
  label: string,
  value: string,
  ok: boolean,
  more: { required?: boolean; fix?: PaperFixField | null; href?: string | null; warn?: string | null } = {},
): PaperCheck {
  return {
    key,
    label,
    value,
    ok,
    required: more.required ?? false,
    fix: ok ? null : (more.fix ?? null),
    href: ok ? null : (more.href ?? null),
    ...(more.warn ? { warn: more.warn } : {}),
  };
}

const COL = {
  no: { key: "no", label: "Item", width: 32 } satisfies PaperColumn,
  item: { key: "item", label: "Description" } satisfies PaperColumn,
  hs: { key: "hs", label: "HS code", width: 58 } satisfies PaperColumn,
  qty: { key: "qty", label: "Quantity", width: 56 } satisfies PaperColumn,
  price: { key: "price", label: "Unit price", width: 70, align: "right" } satisfies PaperColumn,
  amount: { key: "amount", label: "Amount", width: 80, align: "right" } satisfies PaperColumn,
};

const BANK_ROUTE = (c: PaperCtx) => routeOf(c.o) === "letter_of_credit" || routeOf(c.o) === "bank_contract";
const LC = (c: PaperCtx) => routeOf(c.o) === "letter_of_credit";
const lcWord = (c: PaperCtx) => (LC(c) ? "LC" : "Contract");

/** The order's lines with their numbers ("1", "1.1", "2") and totals in the order's currency. */
export function linesOf(c: PaperCtx) {
  const numbers = orderLineNumbers(c.o.lines);
  const t = documentTotals(
    c.o.lines.map((l) => ({ quantity: l.quantity.toString(), unitPrice: l.unitPrice.toString() })),
    figuresOf(c.o.revision).discount,
  );
  return {
    lines: c.o.lines.map((l, i) => ({ ...l, no: numbers[i] ?? String(i + 1) })),
    subtotal: fromMinor(t.subtotal),
    discount: fromMinor(t.discount),
    total: fromMinor(t.total),
  };
}

/** Received and due on the order (in its currency), as on every screen: orderPosition, charged expenses included. */
export function positionOf(c: PaperCtx) {
  const p = orderPositionOf(c.o, fxOf(c.settings, has(c, "expenses")));
  return {
    total: fromMinor(p.totalMinor),
    charged: fromMinor(p.chargedMinor),
    chargedMinor: p.chargedMinor,
    received: fromMinor(p.settledMinor),
    due: fromMinor(p.dueMinor),
    /** The order total and what was charged to the customer. */
    owedMinor: p.owedMinor,
    depositPercent: p.depositPercent,
  };
}

/** "Includes USD 800.00 of expenses charged to you." when anything was charged. */
const chargedLine = (chargedMinor: number, currency: string) =>
  chargedMinor > 0 ? [`Includes ${formatMinor(chargedMinor, currency)} of expenses charged to you.`] : [];

/**
 * The payment sentence from the route (route, balance when, LC terms and days) and the plan's deposit. An order
 * whose quotation's payment was more than a deposit and one balance (design "terms that travel": 30 · 60 · 10
 * after the site test): each part of its plan as it stands now.
 */
export const termsSentence = (c: PaperCtx) =>
  orderPaymentSentence({
    depositPercent: positionOf(c).depositPercent,
    terms: termsOf(c.o),
    accepted: c.o.balanceTerms,
    quote: c.o.revision,
    plan: c.o.receivables.map((r) => ({ amountMinor: decimalToMinor(r.amount), part: r.part, dueRule: r.dueRule, dueDays: r.dueDays, dueOn: fromDbDateOrNull(r.dueOn) })),
    totalMinor: decimalToMinor(c.o.total),
  });

/**
 * What was agreed with the customer, as the order's papers print it: the order's own copy (taken when the
 * quotation was accepted, changed on the order after), else (an older order) its quotation's.
 */
export const agreedOf = (o: PaperCtx["o"]) =>
  o.termsCopied
    ? {
        paymentConditions: o.paymentConditions,
        deliveryConditions: o.deliveryConditions,
        warranty: warrantyLine({ warrantyMonths: o.warrantyMonths, warrantyFrom: o.warrantyFrom, warranty: o.warrantyWords }),
        leadTime: o.leadDays === null ? figuresOf(o.revision).leadTime : leadWords(o.leadDays, o.leadFrom, "customer"),
      }
    : {
        paymentConditions: o.revision.paymentTerms,
        deliveryConditions: o.revision.deliveryTerms,
        warranty: warrantyLine(o.revision),
        leadTime: figuresOf(o.revision).leadTime,
      };

/** The payment conditions agreed: while the route is still the accepted one, or when chosen on the Make page. */
const quotedTerms = (c: PaperCtx) => (quotedTermsPrinted(c.o) ? bullets(agreedOf(c.o).paymentConditions) : []);

/** The shipment the papers speak of (Shipment 1), shipped on (the earliest departure), its B/L and container. */
const shipOf = (c: PaperCtx) => shipFacts(c.o.shipments);

/** The ports: Shipment 1's, else from the terms (loading at the Incoterm place for E/F terms, discharge there for C/D terms, unless the order names its destination). */
function portsOf(c: PaperCtx) {
  const p = portsOfOrder(c.o, shipOf(c).primary);
  return { pol: p.portOfLoading, pod: p.portOfDischarge };
}

/**
 * The details under the title (design "papers in the customer's format", 25 Nov 2026): shipper, buyer, the bank
 * by the payment route (`withBank`: not on the contract, which the LC is opened against) and the shipping.
 */
function detailsOf(c: PaperCtx, withBank: boolean) {
  const b = c.o.bankContract;
  const { pol, pod } = portsOf(c);
  return paperDetailsOf({
    company: c.settings.company,
    buyer: c.customer,
    route: routeOf(c.o),
    withBank,
    contract: b
      ? { number: b.number, reference: b.reference, customerBank: b.customerBank, customerBankAddress: b.customerBankAddress, openedOn: fromDbDateOrNull(b.openedOn) }
      : null,
    proformaIssuedOn: fromDbDateOrNull(c.o.proformaIssuedOn),
    ports: { portOfLoading: pol, portOfDischarge: pod },
    hsCodes: c.o.lines.filter((l) => l.type === "goods").map((l) => ({ customer: l.hsCode, china: l.hsCodeCn })),
  });
}

const totalLabel = (c: PaperCtx) => `Total ${c.o.incoterm}${c.o.incotermPlace ? ` ${c.o.incotermPlace}` : ""}`;

/** The goods with what each paper shows of them: number, item, HS code, quantity, prices. */
function itemRows(c: PaperCtx, onlyGoods = false) {
  const { lines } = linesOf(c);
  return lines
    .filter((l) => !onlyGoods || l.type === "goods")
    .map((l) => ({
      line: l,
      cells: {
        no: l.no,
        item: { item: l.description, model: l.model, zh: l.descriptionZh },
        hs: l.hsCode ?? "",
        // The China customs copy's: China's code, else the customer's.
        hsCn: hsFor("customs", l.hsCode, l.hsCodeCn) ?? "",
        qty: qty(l.quantity, l.unit),
        price: money(l.unitPrice.toString(), c.o.currency),
        amount: money(l.lineTotal.toString(), c.o.currency),
      } as Record<string, PaperCell>,
    }));
}

/** HS codes: the column shows when asked for and some line has one; the check says how many lines have theirs. */
function hsOf(c: PaperCtx) {
  const goods = c.o.lines.filter((l) => l.type === "goods");
  const withHs = goods.filter((l) => l.hsCode).length;
  // Shown when some item has one (the customer's or China's); in the preview also when none has yet, so the
  // missing ones show where they go.
  const show = c.options.showHs !== false && (withHs > 0 || goods.some((l) => l.hsCodeCn) || (!!c.preview && goods.length > 0));
  // The first six digits are the same in every country: an item whose two codes differ there has one wrong.
  const odd = goods.filter((l) => hsMismatch(l.hsCode, l.hsCodeCn));
  const chk = check(
    "hs",
    "HS codes",
    withHs === goods.length ? "on every item" : `${withHs} of ${goods.length} items`,
    withHs === goods.length,
    {
      fix: "hs",
      warn: odd.length
        ? `${odd.map((l) => `${l.description.split(/\r?\n/)[0]!.slice(0, 40)}: ${l.hsCode} here, ${l.hsCodeCn} for China`).join("; ")}. The first six digits are the same in every country; check them under Names and HS codes.`
        : null,
    },
  );
  return {
    show,
    check: chk,
    missing: goods.filter((l) => !l.hsCode).map((l) => ({ id: l.id, description: l.description.split(/\r?\n/)[0]!, model: l.model })),
  };
}

const buyerCheck = (c: PaperCtx) => check("buyer", "Buyer and address", c.customer.name, !!c.customer.name, { required: true });
const linesCheck = (c: PaperCtx, n = c.o.lines.length) =>
  check("lines", "Items", `from the order's item table · ${n} item${n === 1 ? "" : "s"}`, n > 0, { required: true });

function totalsOf(c: PaperCtx) {
  const t = linesOf(c);
  const sums = Number(t.discount)
    ? [
        { label: "Subtotal", value: money(t.subtotal, c.o.currency) },
        { label: "Discount", value: money(-Number(t.discount), c.o.currency) },
      ]
    : [];
  return { sums, total: { label: totalLabel(c), amount: Number(t.total).toFixed(2), currency: c.o.currency } };
}

/* ---------------------------------------------------------------- the papers */

function salesContract(c: PaperCtx): Built {
  const hs = hsOf(c);
  const { pol, pod } = portsOf(c);
  const route = routeOf(c.o);
  const b = c.o.bankContract;
  // The lead time agreed (the order's copy; an older order: the accepted option's).
  const leadTime = agreedOf(c.o).leadTime;
  const shipBy = fromDbDateOrNull(c.o.shipBy);
  // With an LC: its latest shipment date beside ours, and a warning when ours is later (we keep our own).
  const lcLatest = LC(c) ? fromDbDateOrNull(b?.latestShipOn) : null;
  const vsLc = shipByVsLc(shipBy, lcLatest);
  const prices = c.options.prices !== false;
  const columns = [COL.no, COL.item, ...(hs.show ? [COL.hs] : []), COL.qty, ...(prices ? [COL.amount] : [])];
  // The LC / bank contract itself, once known (the sentence above already says how the balance is paid).
  const routeLine =
    route === "letter_of_credit" && (b?.customerBank || b?.number)
      ? `Letter of credit${b?.customerBank ? ` through ${b.customerBank}` : ""}${b?.number ? `, LC No. ${b.number}` : ""}.`
      : route === "bank_contract" && (b?.customerBank || b?.number)
        ? `Bank contract${b?.customerBank ? ` with ${b.customerBank}` : ""}${b?.number ? `, No. ${b.number}` : ""}.`
        : null;
  const mode = SHIP_MODE_LABEL[shipOf(c).primary?.mode ?? "sea"].toLowerCase();
  return {
    checks: [
      buyerCheck(c),
      linesCheck(c),
      check(
        "route",
        "Payment route",
        route ? PAYMENT_ROUTE_SHORT[route] : "not chosen yet",
        !!route,
        {
          required: true,
          href: "payment",
        },
      ),
      check(
        "shipment",
        "Incoterm and ports",
        [`${c.o.incoterm}${c.o.incotermPlace ? ` ${c.o.incotermPlace}` : ""}`, pol && pod ? `${pol} → ${pod}` : null]
          .filter(Boolean)
          .join(" · "),
        true,
      ),
      // Both shown; ours printed. Later than the LC's latest shipment: warned (a new date can be typed here).
      check(
        "shipBy",
        "Ship by",
        shipBy ? `${paperDateText(shipBy)}${lcLatest ? ` · LC latest ${paperDateText(lcLatest)}` : ""}` : lcLatest ? `not set · LC latest ${paperDateText(lcLatest)}` : "not set",
        !!shipBy && !vsLc?.late,
        { fix: "shipBy", warn: vsLc?.late ? `Ours is later than the LC allows: ship by ${paperDateText(lcLatest!)}, or ask for an amendment.` : null },
      ),
      hs.check,
      check("warranty", "Warranty", agreedOf(c.o).warranty ? "as agreed" : c.settings.sales.warrantyTerms ? "from Settings" : "not set", !!warrantyOf(c), {
        href: "/settings/sales",
      }),
    ],
    doc: {
      date: c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: c.o.documentTitle,
      columns,
      rows: itemRows(c).map((r) => r.cells),
      ...totalsOf(c),
      foot: null,
      boxTitle: "Terms",
      bullets: [
        // From the route, with the deposit as the plan asks for it (a plan edited to 50% says 50%).
        termsSentence(c),
        ...(routeLine ? [routeLine] : []),
        ...quotedTerms(c),
        `Shipment: by ${mode}${pol ? ` from ${pol}` : ""}${pod ? ` to ${pod}` : ""}, ${c.o.incoterm}${c.o.incotermPlace ? ` ${c.o.incotermPlace}` : ""}${shipBy ? `, latest ${paperDateText(shipBy)}` : ""}.`,
        ...(leadTime ? [`Delivery: ${leadTime}.`.replace(/\.\.$/, ".")] : []),
        has(c, "delivery_sat")
          ? "Inspection: FAT at the factory before shipment; SAT at the buyer's site."
          : "Inspection: FAT at the supplier before shipment.",
        ...bullets(warrantyOf(c)),
        ...bullets(agreedOf(c.o).deliveryConditions),
      ],
      bank: c.settings.company.bankDetails || null,
      signatures: { left: `For the seller · ${c.company.name}`, right: `For the buyer · ${c.customer.name}` },
      details: detailsOf(c, false),
    },
  };
}

function commercialInvoice(c: PaperCtx): Built {
  const hs = hsOf(c);
  const ship = shipOf(c);
  const s = ship.primary;
  const { pol, pod } = portsOf(c);
  const blNo = ship.blNo;
  const vessel = s?.vessel ?? null;
  const b = c.o.bankContract;
  const lcNo = BANK_ROUTE(c) ? (b?.number ?? null) : null;
  const shipped = ship.shippedOn;
  const prices = c.options.prices !== false;
  const ships = has(c, "shipping");
  // What the customer already paid on the order (the deposit, any advance) comes off the invoice's total: the
  // invoice says what is left to pay, by the customer or under the LC. Never more than the invoice itself.
  const totals = totalsOf(c);
  const invoiceMinor = toMinor(totals.total.amount);
  const advanceMinor = Math.min(toMinor(positionOf(c).received), invoiceMinor);
  const under =
    c.options.advance !== false && prices && advanceMinor > 0
      ? [
          { label: "Less: deposit received", value: money(fromMinor(-advanceMinor), c.o.currency) },
          { label: "Balance payable", value: money(fromMinor(invoiceMinor - advanceMinor), c.o.currency) },
        ]
      : [];
  return {
    checks: [
      buyerCheck(c),
      linesCheck(c),
      hs.check,
      ...(BANK_ROUTE(c)
        ? [check("lc", LC(c) ? "LC number and clause" : "Bank contract number", lcNo ?? "needed", !!lcNo, { required: true, fix: "lcNo" })]
        : []),
      ...(ships
        ? [
            check(
              "vessel",
              "Vessel and ports",
              [vessel, pol && pod ? `${pol} → ${pod}` : (pol ?? pod)].filter(Boolean).join(" · ") || "needed",
              !!vessel,
              {
                required: true,
                fix: "vessel",
              },
            ),
          ]
        : []),
      check("blNo", s?.mode === "air" ? "AWB number" : "B/L number", blNo ?? "needed", !!blNo, { required: true, fix: "blNo" }),
    ],
    doc: {
      date: shipped ?? c.today,
      // The LC or contract number prints in the details' bank part, under the title; beside the date only while it
      // is missing, so the draft shows it is "needed" where the eye looks.
      meta: [
        ...(BANK_ROUTE(c) && !lcNo ? [{ label: `${lcWord(c)} No.`, value: null }] : []),
        { label: s?.mode === "air" ? "AWB No." : "B/L No.", value: blNo },
      ],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, ...(hs.show ? [COL.hs] : []), COL.qty, ...(prices ? [COL.amount] : [])],
      rows: itemRows(c).map((r) => r.cells),
      ...totals,
      under,
      foot: null,
      boxTitle: "Shipment and declaration",
      bullets: [
        `Shipped${vessel ? ` per ${vessel}` : ""}${pol ? ` from ${pol}` : ""}${pod ? ` to ${pod}` : ""}${shipped ? ` on ${paperDateText(shipped)}` : ""}.`,
        "Goods of Chinese origin.",
        c.options.lcStatement !== false && lcNo
          ? `We certify this invoice is true and correct and the goods are as per ${LC(c) ? "LC" : "contract"} ${lcNo}.`
          : "We certify this invoice is true and correct.",
      ],
      bank: null,
      signatures: null,
      details: detailsOf(c, true),
    },
  };
}

/** The suppliers of the order's lines, in the order they first appear. */
export function suppliersOf(o: PaperOrder) {
  return [...new Map(o.lines.flatMap((l) => (l.supplier ? [[l.supplier.id, l.supplier] as const] : []))).values()];
}

/**
 * A purchase order's tax, from the prices frozen on the order's lines: whether
 * they had the tax in them and at what %. Its total is what we owe the supplier
 * (supplierUnitCostMinor × quantity, as on the order's money); with tax added
 * on top, also the prices' own total. The sentence: "Prices include 13% tax.",
 * "Prices are without tax; 13% tax is added on top.", or none at 0%.
 */
export function poTax(lines: { supplierUnitPrice: Prisma.Decimal | null; supplierTaxRate: Prisma.Decimal | null; supplierTaxIncluded: boolean; quantity: Prisma.Decimal }[]) {
  const taxed = lines.filter((l) => l.supplierUnitPrice !== null && Number(l.supplierTaxRate ?? 0) > 0);
  const pricesMinor = lines.reduce((t, l) => t + multiplyMinor(decimalToMinor(l.supplierUnitPrice ?? 0), l.quantity.toString()), 0);
  const owedMinor = lines.reduce(
    (t, l) =>
      t + multiplyMinor(supplierUnitCostMinor(decimalToMinor(l.supplierUnitPrice ?? 0), l.supplierTaxRate?.toString() ?? 0, l.supplierTaxIncluded), l.quantity.toString()),
    0,
  );
  const rates = [...new Set(taxed.map((l) => Number(l.supplierTaxRate)))].sort((a, b) => a - b);
  const rate = rates.length === 1 ? rates[0]! : null;
  const pct = rate === null ? `${rates.join("% or ")}% (by item)` : `${rate}%`;
  const included = taxed.length > 0 && taxed.every((l) => l.supplierTaxIncluded);
  const added = taxed.some((l) => !l.supplierTaxIncluded);
  const sentence = !taxed.length ? null : included ? `Prices include ${pct} tax.` : `Prices are without tax; ${pct} tax is added on top.`;
  return { pricesMinor, owedMinor, rate, added, sentence };
}

/**
 * "Payment: Advance 30%, CNY 3,390.00, when we order; Balance 70%, CNY 7,910.00,
 * on the ready date." from the supplier's payment plan on the order (the
 * company's default until one is saved), as the plan card shows it.
 */
function poPaymentTerms(c: PaperCtx, supplierId: string, currency: string, owedMinor: number): string | null {
  const stored = c.o.payables.filter((r) => r.supplierId === supplierId && r.currency === currency);
  const rows = stored.length
    ? stored.map((r) => ({
        label: r.label,
        percent: r.percent === null ? null : Number(r.percent),
        amountMinor: decimalToMinor(r.amount),
        dueRule: r.dueRule as SupplierDueRule,
        dueOn: fromDbDateOrNull(r.dueOn),
        dueDays: r.dueDays,
      }))
    : startingPlan(c.o.lines, supplierId, c.settings.sales.supplierAdvancePercent, owedMinor);
  if (!rows.length || owedMinor <= 0) return null;
  const when = (r: (typeof rows)[number]) =>
    r.dueRule === "on_order"
      ? "when we order"
      : r.dueRule === "on_ready"
        ? "on the ready date"
        : r.dueRule === "on_ship_plus_days"
          ? `${r.dueDays ?? 0} days after shipping`
          : r.dueOn
            ? `by ${paperDateText(r.dueOn)}`
            : SUPPLIER_DUE_RULE_LABEL[r.dueRule];
  const named = (r: (typeof rows)[number]) =>
    r.percent !== null && !/%/.test(r.label) ? `${r.label} ${Math.round(r.percent * 100) / 100}%` : r.label;
  return `Payment: ${rows.map((r) => `${named(r)}, ${formatMinor(r.amountMinor, currency)}, ${when(r)}`).join("; ")}.`;
}

/** What the supplier said in a PO paper's words: the lead time counts from our advance, our order, or the drawings. */
const PO_LEAD_FROM: Record<string, string> = { after_payment: "after our deposit", after_order: "after our order", after_drawings: "after the drawings are approved" };

/**
 * What was agreed with the supplier, as its purchase order prints it (design "terms that travel", step 3): the offer
 * its lines were bought on ("Your offer", its number and day), the delivery basis, the lead time with the ready date,
 * the warranty, the payment note and our notes — the purchase order's own copy once sent, else the offer's. An offer
 * that says none of it prints as before.
 */
function poOffer(c: PaperCtx, supplierId: string | null, lines: PaperCtx["o"]["lines"], readyOn: ISODate | null) {
  const q = lines.map((l) => l.quoteLine?.supplierQuoteLine?.supplierQuote).find((x) => !!x) ?? null;
  const po = c.o.purchaseOrders.find((p) => p.supplierId === supplierId) ?? null;
  if (!q && !po?.termsCopied) return null;
  const a = po ? supplierAgreed(po, q) : supplierAgreed({ termsCopied: false } as Parameters<typeof supplierAgreed>[0], q);
  const basis = a.basis ? `${a.basis}${a.basisPlace ? ` ${a.basisPlace}` : ""}` : null;
  const lead =
    a.leadDays !== null
      ? `ready ${a.leadDays} day${a.leadDays === 1 ? "" : "s"} ${PO_LEAD_FROM[a.leadFrom ?? "after_payment"] ?? PO_LEAD_FROM.after_payment}`
      : a.leadTime?.trim()
        ? `lead time ${a.leadTime.trim().replace(/[.;,\s]+$/, "")}`
        : null;
  const said = [basis, lead].filter(Boolean).join(", ");
  return {
    ref: q ? `${q.reference ? `${q.reference} of` : "dated"} ${paperDateText(fromDbDate(q.receivedOn))}` : null,
    delivery: said ? `Delivery: ${said}${readyOn ? `, by ${paperDateText(readyOn)}` : ""}.` : null,
    warranty: a.warrantyLine ? `Warranty: ${a.warrantyLine}` : null,
    note: a.paymentNote?.trim() || null,
    notes: a.notes?.trim() || null,
  };
}

function purchaseOrder(c: PaperCtx): Built {
  const suppliers = suppliersOf(c.o);
  const f = suppliers.find((x) => x.id === c.ref) ?? suppliers[0] ?? null;
  const { lines } = linesOf(c);
  const mine = lines.filter((l) => f && l.supplierId === f.id);
  // The supplier's currency, frozen on its lines (never guessed).
  const currency = mine.find((l) => l.supplierCurrency)?.supplierCurrency ?? null;
  const priced = mine.filter((l) => l.supplierUnitPrice !== null);
  // This supplier's own ready date (one per supplier).
  const readyOn = supplierReadyOf(c.o, f?.id ?? null);
  const tax = poTax(priced);
  const paid = c.o.supplierPaid.map(asSupplierPayment).filter((p) => f && p.supplierId === f.id);
  // Where we stand with this supplier, as on the order's money (supplierPosition): paid, what it bears, still to pay.
  const position = f && currency ? (supplierPositionOf(c.o, fxOf(c.settings, has(c, "expenses"))).find((r) => r.key === `${f.id}:${currency}`) ?? null) : null;
  const borne = c.o.expenses.filter((e) => f && e.borneBy === "supplier" && e.supplierId === f.id);
  const terms = f && currency ? poPaymentTerms(c, f.id, currency, tax.owedMinor) : null;
  const offer = poOffer(c, f?.id ?? null, mine, readyOn);
  const poNumber = (f && c.o.purchaseOrders.find((p) => p.supplierId === f.id)?.number) || null;
  return {
    n: suppliers.length > 1 && f ? suppliers.indexOf(f) + 1 : null,
    checks: [
      check("supplier", "Supplier", f?.name ?? "no item has a supplier", !!f, { required: true, href: "supplier" }),
      check("lines", "Supplier items", `${mine.length} item${mine.length === 1 ? "" : "s"} from the order's item table`, mine.length > 0, {
        required: true,
      }),
      check(
        "prices",
        "Supplier prices",
        !currency ? "no currency on the items" : priced.length === mine.length ? `in ${currency}` : `${mine.length - priced.length} item(s) without a price`,
        mine.length > 0 && priced.length === mine.length && !!currency,
        {
          required: true,
          href: "supplier",
        },
      ),
      check("readyOn", "Ready date", readyOn ? paperDateText(readyOn) : "not set", !!readyOn, { fix: "readyOn" }),
    ],
    doc: {
      party: { name: f?.name ?? "Supplier", address: f?.address ?? null },
      date: fromDbDateOrNull(c.o.supplierOrderedOn) ?? c.today,
      meta: [
        // The purchase order's own number, with the sales order it is for (review 24 Nov: it asked the supplier to
        // quote the SO number).
        ...(poNumber ? [{ label: "PO No.", value: poNumber }] : []),
        { label: poNumber ? "For our order" : "Our order", value: c.o.refNo },
        ...(offer?.ref ? [{ label: "Your offer", value: offer.ref }] : []),
        { label: "Ready by", value: date(readyOn) ?? "to confirm" },
      ],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, COL.qty, COL.price, COL.amount],
      rows: mine.map((l) => ({
        no: l.no,
        // The supplier reads Chinese: the item's Chinese prints under it on the order in English + 中文.
        item: { item: l.description, model: l.model, zh: l.descriptionZh },
        qty: qty(l.quantity, l.unit),
        price: l.supplierUnitPrice !== null && currency ? money(l.supplierUnitPrice.toString(), currency) : "",
        // Exact: price × quantity in minor units (as what we owe is worked out), not floating point.
        amount:
          l.supplierUnitPrice !== null && currency ? money(fromMinor(multiplyMinor(decimalToMinor(l.supplierUnitPrice), l.quantity.toString())), currency) : "",
      })),
      // Tax added on top: the prices' total, the tax and the total with tax (what we owe the supplier).
      sums:
        tax.added && currency
          ? [
              { label: "Total without tax", value: money(fromMinor(tax.pricesMinor), currency) },
              { label: tax.rate === null ? "Tax" : `Tax ${tax.rate}%`, value: money(fromMinor(tax.owedMinor - tax.pricesMinor), currency) },
            ]
          : [],
      total: currency ? { label: tax.added ? "Total with tax" : "Total", amount: fromMinor(tax.owedMinor), currency } : null,
      foot: null,
      boxTitle: "Terms",
      bullets: [
        offer?.delivery ?? (readyOn ? { label: "Ready by:", value: date(readyOn) } : "Ready date: to be confirmed by the supplier."),
        ...(tax.sentence ? [tax.sentence] : []),
        ...(terms ? [terms] : []),
        ...(offer?.note ? [offer.note] : []),
        ...(offer?.warranty ? [offer.warranty] : []),
        ...paid.map((p) => ({ label: `Paid on ${paperDateText(fromDbDate(p.paidOn))}:`, value: money(p.amount.toString(), p.currency) })),
        // Expenses the supplier bears come off what we owe it (as on the order's money).
        ...borne.map((e) => ({ label: `Charged to you on ${paperDateText(fromDbDate(e.spentOn))}:`, value: money(e.amount.toString(), e.currency) })),
        ...(position && (paid.length || borne.length) ? [{ label: "Still to pay:", value: money(fromMinor(position.toPayMinor), position.currency) }] : []),
        `Please quote our order number ${poNumber ?? c.o.refNo} on every document and on the packing.`,
        ...(c.o.shippingMarks ? [{ label: "Shipping marks:", value: `\n${c.o.shippingMarks}` }] : []),
        ...(offer?.notes ? [offer.notes] : []),
      ],
      bank: null,
      signatures: { left: `For the buyer · ${c.company.name}`, right: `For the supplier · ${f?.name ?? ""}` },
    },
  };
}

const kg = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const m3 = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 3 });

function shippingAdvice(c: PaperCtx): Built {
  const ship = shipOf(c);
  const s = ship.primary;
  const blNo = ship.blNo;
  // Once it has sailed, the day it left (as the commercial invoice says), not the booking's ETD (review 24 Nov:
  // "ETD: JAN 10, 2027" printed after the ship left on 24 Nov).
  const sailed = fromDbDateOrNull(s?.departedOn);
  const etd = sailed ?? fromDbDateOrNull(s?.etd);
  const eta = fromDbDateOrNull(s?.eta);
  const rows = itemRows(c, true);
  const goods = rows.map((r) => r.line);
  const sum = (f: (l: (typeof goods)[number]) => number) => goods.reduce((t, l) => t + f(l), 0);
  const air = s?.mode === "air";
  return {
    checks: [
      check("vessel", air ? "Flight" : "Vessel", s?.vessel ?? "needed", !!s?.vessel, { required: true, fix: "vessel" }),
      check("blNo", air ? "AWB number" : "B/L number", blNo ?? "needed", !!blNo, { required: true, fix: "blNo" }),
      check("etd", sailed ? "Left on" : "ETD", etd ? paperDateText(etd) : "needed", !!etd, { required: true, fix: "etd" }),
      check("eta", "ETA", eta ? paperDateText(eta) : "not known", !!eta, { fix: "eta" }),
      check("container", "Container", s?.containerNo ?? "not set", !!s?.containerNo, {
        href: "shipping#shipments",
      }),
      check(
        "packing",
        "Packages and weights",
        c.o.packedAt ? `${sum((l) => l.packages ?? 0)} packages` : "packing list not made",
        !!c.o.packedAt,
        { href: "shipping#packing" },
      ),
    ],
    doc: {
      date: c.today,
      meta: [
        { label: "Order No.", value: c.o.refNo },
        { label: air ? "AWB No." : "B/L No.", value: blNo },
      ],
      heading: c.o.documentTitle,
      columns: [
        COL.no,
        COL.item,
        COL.qty,
        { key: "packages", label: "Packages", width: 76, wrap: true },
        { key: "gross", label: "G.W. (kg)", width: 56, align: "right" },
        { key: "cbm", label: "CBM", width: 44, align: "right" },
      ],
      rows: rows.map(({ line: l, cells }) => ({
        no: cells.no!,
        item: cells.item!,
        qty: cells.qty!,
        packages: l.packages ? countText(l.packages, l.packageType) : "",
        gross: l.grossWeightKg !== null ? kg(Number(l.grossWeightKg)) : "",
        cbm: l.cbm !== null ? m3(Number(l.cbm)) : "",
      })),
      sums: [],
      total: null,
      foot: {
        label: `Total: ${goods.length} item${goods.length === 1 ? "" : "s"}`,
        cells: {
          packages: String(sum((l) => l.packages ?? 0) || ""),
          gross: sum((l) => Number(l.grossWeightKg ?? 0)) ? kg(sum((l) => Number(l.grossWeightKg ?? 0))) : "",
          cbm: sum((l) => Number(l.cbm ?? 0)) ? m3(sum((l) => Number(l.cbm ?? 0))) : "",
        },
      },
      boxTitle: "Shipment",
      bullets: [
        ...(s?.vessel ? [{ label: air ? "Flight:" : "Vessel:", value: s.vessel }] : []),
        ...(blNo ? [{ label: air ? "AWB No.:" : "B/L No.:", value: blNo }] : []),
        ...(s?.containerNo ? [{ label: "Container:", value: `${s.containerNo}${s.containerType ? ` (${s.containerType})` : ""}` }] : []),
        // The ports are in the details under the title.
        ...(etd ? [{ label: sailed ? (air ? "Departed:" : "Sailed on:") : "ETD:", value: date(etd) }] : []),
        ...(eta ? [{ label: "ETA:", value: date(eta) }] : []),
        ...(s?.forwarder ? [{ label: "Forwarder:", value: s.forwarder }] : []),
        ...(c.o.shippingMarks ? [{ label: "Shipping marks:", value: `\n${c.o.shippingMarks}` }] : []),
      ],
      bank: null,
      signatures: null,
      details: detailsOf(c, true),
    },
  };
}

/** What a receipt is kept with: when any of it differs from the payment now, the payment was corrected and the receipt is kept again. */
export const receiptMark = (p: { amount: { toString(): string }; bankCharges: { toString(): string }; paidOn: Date; method: string; reference: string | null }) => ({
  amount: Number(p.amount.toString()).toFixed(2),
  bankCharges: Number(p.bankCharges.toString()).toFixed(2),
  paidOn: fromDbDate(p.paidOn),
  method: p.method,
  reference: p.reference ?? "",
});

function paymentReceipt(c: PaperCtx): Built {
  const list = c.o.allocations.map(asPayment);
  const p = c.ref ? list.find((x) => x.id === c.ref) : list.at(-1);
  const live = positionOf(c);
  // The account as it stood once this payment counted (the payments up to it, in date order), not as it stands
  // today: a receipt says the same whenever it is printed.
  const settledMinor = (p ? list.slice(0, list.indexOf(p) + 1) : list).reduce((t, x) => t + toMinor(x.amount.toString()) + toMinor(x.bankCharges.toString()), 0);
  const pos = { ...live, received: fromMinor(settledMinor), due: fromMinor(Math.max(live.owedMinor - settledMinor, 0)) };
  // The payment requests it paid: money pays the earliest row of the plan first.
  const plan = livePlanOfPaper(c.o);
  const paid = p
    ? (spreadPayments(
        plan,
        list.map((x) => ({ id: x.id, minor: toMinor(x.amount.toString()) + toMinor(x.bankCharges.toString()) })),
      ).get(p.id) ?? [])
    : [];
  const rowsPaid = paid.map((x) => ({ label: plan[x.index]!.label, number: paperNumber(c.o.refNo, "payment-request", plan[x.index]!.requestNo ?? x.index + 1) }));
  return {
    // Given when the payment was recorded: voiding or back-dating another payment never moves it.
    n: p ? (p.receiptNo ?? list.indexOf(p) + 1) : null,
    checks: [
      check(
        "payment",
        "Payment",
        p ? `${paperMoneyText(p.amount.toString(), p.currency)} on ${paperDateText(fromDbDate(p.paidOn))}` : "no payment recorded",
        !!p,
        { required: true, href: "payment" },
      ),
    ],
    doc: {
      date: p ? fromDbDate(p.paidOn) : c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: null,
      columns: [
        { key: "no", label: "No.", width: 32 },
        { key: "item", label: "For" },
        { key: "ref", label: "Reference", width: 120, wrap: true },
        COL.amount,
      ],
      rows: p
        ? [
            {
              no: "1",
              item: { item: `${rowsPaid.length ? rowsPaid.map((r) => r.label).join(" and ") : PAYMENT_KIND_LABEL[p.kind]} for order ${c.o.refNo}` },
              ref: p.reference ?? "",
              amount: money(p.amount.toString(), p.currency),
            },
            ...(Number(p.bankCharges)
              ? [
                  {
                    no: "2",
                    item: { item: "Bank charges on the way (counted as paid)" },
                    ref: "",
                    amount: money(p.bankCharges.toString(), p.currency),
                  },
                ]
              : []),
          ]
        : [],
      sums: [],
      total: p ? { label: "Received", amount: (Number(p.amount) + Number(p.bankCharges)).toFixed(2), currency: p.currency } : null,
      foot: null,
      boxTitle: "Account",
      bullets: p
        ? [
            `Received with thanks by ${PAYMENT_METHOD_LABEL[p.method]} on ${paperDateText(fromDbDate(p.paidOn))}.`,
            ...(rowsPaid.length ? [`Against payment request${rowsPaid.length > 1 ? "s" : ""} ${rowsPaid.map((r) => r.number).join(" and ")}.`] : []),
            { label: "Order total:", value: money(pos.total, c.o.currency) },
            ...(pos.chargedMinor > 0 ? [{ label: "Charged to you:", value: money(pos.charged, c.o.currency) }] : []),
            { label: "Received so far:", value: money(pos.received, c.o.currency) },
            { label: "Still due:", value: money(pos.due, c.o.currency) },
          ]
        : [],
      bank: null,
      signatures: null,
    },
  };
}

/** The order's plan as it stands now: each instalment named from its amount and dated from its rule. */
export function livePlanOfPaper(o: PaperOrder) {
  return livePlanOfOrder(o).items;
}

function paymentRequest(c: PaperCtx): Built {
  const items = livePlanOfPaper(c.o);
  const pos = positionOf(c);
  const item = items.find((x) => x.id === c.ref) ?? null;
  // What is still open on this part after the money received (the earliest part first): a paid part asks for
  // nothing (review 24 Nov: a paid order's request said "Amount due USD 6,600" beside "Received USD 22,000").
  const row = item ? (planStatus(items, toMinor(pos.received), c.today, 0).find((x) => x.id === item.id) ?? null) : null;
  const amount = item ? fromMinor(row ? row.openMinor : item.amountMinor) : pos.due;
  const partPaid = row ? row.paidMinor : 0;
  const label = item ? item.label : "Balance due on the order";
  const due = item ? item.dueOn : null;
  // Its number was given when the plan row was made (never moved by a void, a back-date or a rebuilt plan);
  // the balance asked for without a plan has the order's own (PR-2026-0031).
  const n = item ? (item.requestNo ?? items.indexOf(item) + 1) : null;
  const number = paperNumber(c.o.refNo, "payment-request", n);
  return {
    n,
    checks: [
      check("amount", "Amount", paperMoneyText(amount, c.o.currency), Number(amount) > 0, { required: true }),
      check("bank", "Our bank details", c.settings.company.bankDetails ? "from Settings" : "not set", !!c.settings.company.bankDetails, {
        required: true,
        href: "/settings/company",
      }),
    ],
    doc: {
      date: c.today,
      meta: [
        { label: "Order No.", value: c.o.refNo },
        { label: "Due by", value: date(due) ?? "on receipt" },
        ...(c.revision ? [{ label: "Revision", value: `R${c.revision.n}` }] : []),
      ],
      heading: null,
      columns: [{ key: "no", label: "No.", width: 32 }, { key: "item", label: "For" }, { key: "due", label: "Due", width: 90 }, COL.amount],
      rows: [
        {
          no: "1",
          item: { item: `${label} · order ${c.o.refNo}` },
          due: date(due) ?? "on receipt",
          amount: money(item ? fromMinor(item.amountMinor) : amount, c.o.currency),
        },
      ],
      sums: [
        { label: "Order total", value: money(pos.total, c.o.currency) },
        ...(pos.chargedMinor > 0 ? [{ label: "Charged to you (expenses)", value: money(pos.charged, c.o.currency) }] : []),
        { label: "Received so far", value: money(pos.received, c.o.currency) },
        ...(partPaid > 0 ? [{ label: "Paid on this part", value: money(fromMinor(partPaid), c.o.currency) }] : []),
      ],
      total: { label: Number(amount) > 0 ? "Amount due" : "Paid in full", amount: Number(amount).toFixed(2), currency: c.o.currency },
      foot: null,
      boxTitle: "Payment",
      bullets: [
        Number(amount) > 0
          ? `Please pay ${paperMoneyText(amount, c.o.currency)}${due ? ` by ${paperDateText(due)}` : ""} to the account below.`
          : "This part is paid in full. Thank you.",
        // The balance asked for includes what was charged to them (an instalment of the plan does not).
        ...(item ? [] : chargedLine(pos.chargedMinor, c.o.currency)),
        `Please quote ${number} with the payment.`,
        ...(c.revision ? [`This replaces the request sent on ${paperDateText(c.revision.replaces)}.`] : []),
        termsSentence(c),
        ...quotedTerms(c),
      ],
      bank: c.settings.company.bankDetails || null,
      signatures: null,
    },
  };
}

/** The factory test kept on Production: the one done, else the one planned. */
export function fatOf(c: { o: PaperOrder }) {
  return c.o.suppliers.find((f) => f.fatDoneOn || f.fatResult) ?? c.o.suppliers.find((f) => f.fatPlannedOn) ?? null;
}

const FAT_WORD: Record<string, string> = { passed: "Passed", passed_with_remarks: "Passed with remarks", failed: "Failed" };

/** The FAT report from Production's Factory test section. */
function fatReport(c: PaperCtx, t: NonNullable<ReturnType<typeof fatOf>>): Built {
  const day = fromDbDateOrNull(t.fatDoneOn);
  const result = t.fatResult ? (FAT_WORD[t.fatResult] ?? t.fatResult) : null;
  return {
    checks: [
      check("item", "The factory test", t.supplier?.name ? `at ${t.supplier.name}` : "on Production", true, { required: true, href: "production" }),
      check("done", "Recorded", day ? [`Done ${day}`, result].filter(Boolean).join(" · ") : "no result yet", !!day, { required: true, href: "production" }),
    ],
    doc: {
      date: day ?? c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }, ...(result ? [{ label: "Result", value: result }] : [])],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, COL.qty, { key: "result", label: "Result", width: 90, wrap: true }],
      rows: itemRows(c, true).map((r) => ({ no: r.cells.no!, item: r.cells.item!, qty: r.cells.qty!, result: result ?? "" })),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "Factory acceptance test",
      bullets: [
        ...(day ? [{ label: "Date:", value: date(day) }] : []),
        ...(t.supplier?.name ? [{ label: "Supplier:", value: t.supplier.name }] : []),
        ...(t.fatAttendedBy ? [{ label: "Attended by:", value: t.fatAttendedBy.name }] : []),
        ...(t.fatRemarks ? [t.fatRemarks] : []),
      ],
      bank: null,
      signatures: { left: "Tested by", right: "Witnessed by" },
    },
  };
}

/** The FAT report; without a factory test on Production there is nothing to print yet. */
function report(c: PaperCtx): Built {
  const test = fatOf(c);
  if (test) return fatReport(c, test);
  return {
    checks: [check("item", "The factory test", "no factory test on Production yet", false, { required: true, href: "production" })],
    doc: {
      date: c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, COL.qty],
      rows: itemRows(c, true).map((r) => ({ no: r.cells.no!, item: r.cells.item!, qty: r.cells.qty! })),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "Factory acceptance test",
      bullets: [],
      bank: null,
      signatures: { left: "Tested by", right: "Witnessed by" },
    },
  };
}

function deliveryNote(c: PaperCtx): Built {
  const on = fromDbDateOrNull(c.o.delivery?.deliveredOn);
  // Worked out from the goods lines (the worst of them): the only place a condition is recorded.
  const worked = deliveryConditionOf(c.o.lines.filter((l) => l.type === "goods"));
  const condition = worked ? DELIVERY_CONDITION_LABEL[worked] : null;
  return {
    checks: [
      check("delivered", "Delivered on", on ? paperDateText(on) : "not recorded", !!on, { required: true, href: "delivery" }),
      check("condition", "Condition", condition ? `${condition} (from the items)` : "not recorded on the items", !!condition, { href: "delivery" }),
      linesCheck(c, c.o.lines.filter((l) => l.type === "goods").length),
    ],
    doc: {
      date: on ?? c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: c.o.documentTitle,
      columns: [
        COL.no,
        COL.item,
        COL.qty,
        { key: "delivered", label: "Delivered", width: 62 },
        { key: "condition", label: "Condition", width: 82, wrap: true },
      ],
      // What reached the customer line by line (the line table's Delivered columns).
      rows: itemRows(c, true).map(({ line: l, cells }) => {
        const got = Number(l.deliveredQty);
        const cond = l.deliveredCondition ? LINE_CONDITION_LABEL[l.deliveredCondition as LineCondition] : null;
        return {
          no: cells.no!,
          item: cells.item!,
          qty: cells.qty!,
          delivered: got > 0 ? qty(l.deliveredQty, l.unit) : on && !l.deliveredCondition ? cells.qty! : "",
          condition: [cond, l.deliveryNote].filter(Boolean).join(" · "),
        };
      }),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "Delivery",
      bullets: [
        ...(on ? [{ label: "Delivered on:", value: date(on) }] : []),
        ...(condition ? [{ label: "Condition:", value: condition }] : []),
        ...bullets(c.o.delivery?.note ?? null),
        "Received the goods above in the condition stated.",
      ],
      bank: null,
      signatures: { left: `Delivered by · ${c.company.name}`, right: `Received by · ${c.customer.name}` },
    },
  };
}

function satCertificate(c: PaperCtx): Built {
  const checks = c.o.satChecks;
  const passed = checks.filter((x) => x.result === "pass" || x.result === "not_applicable").length;
  const failed = checks.filter((x) => x.result === "fail").length;
  const on = fromDbDateOrNull(c.o.delivery?.satDoneOn);
  return {
    checks: [
      check(
        "checks",
        "SAT checks",
        checks.length ? `${passed} of ${checks.length} passed${failed ? `, ${failed} failed` : ""}` : "no SAT list yet",
        checks.length > 0 && passed === checks.length,
        {
          required: true,
          href: "delivery",
        },
      ),
      check("done", "Signed off on", on ? paperDateText(on) : "not yet", !!on, { required: true, href: "delivery" }),
      check("by", "Signed by", c.o.delivery?.satSignedBy ?? "not recorded", !!c.o.delivery?.satSignedBy, { href: "delivery" }),
      check("warranty", "Warranty", agreedOf(c.o).warranty ? "as agreed" : c.settings.sales.warrantyTerms ? "from Settings" : "not set", !!warrantyOf(c), {
        href: "/settings/sales",
      }),
    ],
    doc: {
      date: on ?? c.today,
      meta: [{ label: "Order No.", value: c.o.refNo }],
      heading: c.o.documentTitle,
      columns: [
        { key: "no", label: "No.", width: 32 },
        { key: "check", label: "Check" },
        { key: "result", label: "Result", width: 62 },
        { key: "note", label: "Note", width: 130, wrap: true },
      ],
      rows: checks.map((x, i) => ({ no: String(i + 1), check: x.item, result: SAT_RESULT_LABEL[x.result], note: x.note ?? "" })),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "Result",
      bullets: [
        ...(on ? [`Machine accepted by the customer on ${paperDateText(on)}.`] : []),
        ...(on ? [{ label: "Warranty starts:", value: date(on) }] : []),
        ...bullets(warrantyOf(c)),
        ...(c.o.delivery?.satSignedBy ? [{ label: "Signed for the customer:", value: c.o.delivery.satSignedBy }] : []),
        ...(c.o.delivery?.satEngineer ? [{ label: "Our engineer:", value: c.o.delivery.satEngineer.name }] : []),
      ],
      bank: null,
      signatures: { left: `For the seller · ${c.company.name}`, right: `For the buyer · ${c.customer.name}` },
    },
  };
}

/** The LC's checks shared by the bank papers. */
function lcChecks(c: PaperCtx, need: ("lcNo" | "customerBank" | "ourBank")[]) {
  const b = c.o.bankContract;
  const out: PaperCheck[] = [
    check("lcNo", LC(c) ? "LC number" : "Contract number", b?.number ?? "needed", !!b?.number, {
      required: need.includes("lcNo"),
      fix: "lcNo",
    }),
    check("customerBank", "Customer's bank", b?.customerBank ?? "needed", !!b?.customerBank, {
      required: need.includes("customerBank"),
      fix: "customerBank",
    }),
    check("ourBank", "Our bank", b?.ourBank ?? "needed", !!b?.ourBank, { required: need.includes("ourBank"), fix: "ourBank" }),
  ];
  return out;
}

/**
 * What the bank papers draw: the LC balance (the plan's LC part, else the order
 * less its deposit), never more; less when the LC is for less. Never the whole
 * order total. In the LC's currency when it has one (else the order's).
 */
function lcAmount(c: PaperCtx) {
  const b = c.o.bankContract;
  const balanceMinor = lcBalanceMinor(c.o);
  const lcMinor = b?.amount !== null && b?.amount !== undefined ? toMinor(b.amount.toString()) : null;
  return {
    amount: fromMinor(lcMinor === null ? balanceMinor : Math.min(lcMinor, balanceMinor)),
    currency: b?.currency ?? c.o.currency,
    lcMinor,
    balanceMinor,
  };
}

/** The LC's own amount against the LC balance, when both are known: a check on the Make page when they differ. */
function lcAmountCheck(c: PaperCtx): PaperCheck[] {
  const a = lcAmount(c);
  if (a.lcMinor === null) return [];
  const currency = a.currency;
  return [
    // Not ok: the paper still draws no more than the balance; the LC (or the plan) needs a look.
    check(
      "lcAmount",
      `${lcWord(c)} amount`,
      a.lcMinor === a.balanceMinor && currency === c.o.currency
        ? `${formatMinor(a.lcMinor, currency)}, the ${lcWord(c)} balance`
        : `${formatMinor(a.lcMinor, currency)}, balance ${formatMinor(a.balanceMinor, c.o.currency)}`,
      a.lcMinor === a.balanceMinor && currency === c.o.currency,
    ),
  ];
}

function billOfExchange(c: PaperCtx): Built {
  const b = c.o.bankContract;
  const a = lcAmount(c);
  const opened = fromDbDateOrNull(b?.openedOn);
  const ci = paperNumber(c.o.refNo, "commercial-invoice");
  return {
    checks: [
      ...lcChecks(c, ["lcNo", "customerBank"]),
      check("amount", "Amount", paperMoneyText(a.amount, a.currency), Number(a.amount) > 0, { required: true }),
      ...lcAmountCheck(c),
    ],
    doc: {
      party: { name: b?.customerBank ?? "The issuing bank" },
      date: c.today,
      meta: [
        { label: "LC No.", value: b?.number ?? null },
        { label: "Order No.", value: c.o.refNo },
      ],
      heading: null,
      columns: [COL.no, COL.item, COL.qty],
      rows: itemRows(c).map((r) => ({ no: r.cells.no!, item: r.cells.item!, qty: r.cells.qty! })),
      sums: [],
      total: { label: "Exchange for", amount: Number(a.amount).toFixed(2), currency: a.currency },
      foot: null,
      boxTitle: "Exchange",
      bullets: [
        `At ______ sight of this FIRST of Exchange (SECOND of the same tenor and date being unpaid) pay to the order of ${b?.ourBank ?? "our bank"} the sum of ${paperWordsText(a.amount, a.currency)}.`,
        `Drawn under ${b?.customerBank ?? "the issuing bank"} letter of credit No. ${b?.number ?? "______"}${opened ? ` dated ${paperDateText(opened)}` : ""}.`,
        `Value received, as per our commercial invoice ${ci}.`,
      ],
      bank: null,
      // Only we sign it: one signature block, ours.
      signatures: { left: `For and on behalf of · ${c.company.name}`, right: "" },
    },
  };
}

function beneficiaryCertificate(c: PaperCtx): Built {
  const b = c.o.bankContract;
  const clauses = bullets(b?.note);
  return {
    checks: [
      ...lcChecks(c, ["lcNo"]),
      check(
        "clauses",
        "What the LC asks us to certify",
        clauses.length ? `${clauses.length} from the LC's note` : "the usual statements (none in the LC's note)",
        clauses.length > 0,
        { href: "payment" },
      ),
    ],
    doc: {
      date: c.today,
      // The LC number prints in the details' bank part; beside the date only while it is missing ("needed").
      meta: [
        ...(b?.number ? [] : [{ label: "LC No.", value: null }]),
        { label: "Invoice No.", value: paperNumber(c.o.refNo, "commercial-invoice") },
      ],
      heading: c.o.documentTitle,
      columns: [COL.no, COL.item, COL.qty],
      rows: itemRows(c).map((r) => ({ no: r.cells.no!, item: r.cells.item!, qty: r.cells.qty! })),
      sums: [],
      total: null,
      foot: null,
      boxTitle: "We certify that",
      bullets: clauses.length
        ? clauses
        : [
            "One full set of non-negotiable shipping documents has been sent to the applicant after shipment.",
            "The goods are brand new, made in China, and as per the contract and the LC.",
            `The goods were shipped under LC No. ${b?.number ?? "______"}${b?.customerBank ? ` issued by ${b.customerBank}` : ""}.`,
          ],
      bank: null,
      // Only we sign it: one signature block, ours.
      signatures: { left: `For and on behalf of · ${c.company.name}`, right: "" },
      details: detailsOf(c, true),
    },
  };
}

/** How many originals and copies of each paper go to the bank. */
const SETS: Partial<Record<OrderDocumentKind | PaperKind, [number, number]>> = {
  bill_of_lading: [3, 3],
  airway_bill: [1, 2],
  commercial_invoice: [3, 3],
  packing_list: [3, 3],
  certificate_of_origin: [1, 2],
  insurance: [2, 1],
  proforma_invoice: [1, 1],
  sales_contract: [1, 1],
  inspection: [1, 2],
  "bill-of-exchange": [2, 0],
  "beneficiary-certificate": [1, 1],
};

function coverLetter(c: PaperCtx): Built {
  const b = c.o.bankContract;
  const mode = shipOf(c).primary?.mode ?? "sea";
  // The papers enclosed: the set the shipment needs that the company uses (Settings › Papers we use), and any already in.
  const set = documentsInUse(routeOf(c.o), mode, c.settings.papers.off, (k) =>
    k === "proforma_invoice" ? !!c.o.proformaNo : k === "packing_list" ? !!c.o.packedAt : c.o.documents.some((d) => d.kind === k && documentDone(d.status)),
  );
  const numberOf = (kind: OrderDocumentKind) => {
    // The B/L or AWB is the shipment's number (its row's shipment, else Shipment 1): the row keeps none of its own.
    if (kind === "bill_of_lading" || kind === "airway_bill") {
      const row = c.o.documents.find((d) => d.kind === kind && d.shipmentId);
      return (c.o.shipments.find((x) => x.id === row?.shipmentId) ?? shipOf(c).primary)?.blNo ?? null;
    }
    const row = c.o.documents.find((d) => d.kind === kind && d.number);
    if (row) return row.number;
    if (kind === "proforma_invoice") return c.o.proformaNo;
    if (kind === "packing_list") return packingListNo(c.o.refNo);
    return null;
  };
  const papers: { label: string; number: string | null; set: [number, number] }[] = [
    ...set.map((k) => ({ label: ORDER_DOCUMENT_LABEL[k], number: numberOf(k), set: SETS[k] ?? [1, 1] })),
    ...(LC(c)
      ? (["bill-of-exchange", "beneficiary-certificate"] as const).map((k) => ({
          label: k === "bill-of-exchange" ? "Bill of exchange" : "Beneficiary certificate",
          number: paperNumber(c.o.refNo, k),
          set: SETS[k]!,
        }))
      : []),
  ];
  const a = lcAmount(c);
  return {
    checks: [...lcChecks(c, ["lcNo", "ourBank"]), ...lcAmountCheck(c), check("set", "The document set", `${papers.length} documents`, papers.length > 0)],
    doc: {
      party: { name: b?.ourBank ?? "Our bank" },
      date: c.today,
      meta: [
        { label: `${lcWord(c)} No.`, value: b?.number ?? null },
        { label: "Order No.", value: c.o.refNo },
      ],
      heading: null,
      columns: [
        { key: "no", label: "No.", width: 32 },
        { key: "item", label: "Document" },
        { key: "number", label: "Number", width: 120, wrap: true },
        { key: "originals", label: "Originals", width: 60, align: "right" },
        { key: "copies", label: "Copies", width: 50, align: "right" },
      ],
      rows: papers.map((p, i) => ({
        no: String(i + 1),
        item: p.label,
        number: p.number ?? "",
        originals: String(p.set[0]),
        copies: String(p.set[1]),
      })),
      sums: [],
      total: { label: LC(c) ? "Amount drawn" : "Amount", amount: Number(a.amount).toFixed(2), currency: a.currency },
      foot: null,
      boxTitle: "Please",
      bullets: [
        `Present these documents to ${b?.customerBank ?? "the customer's bank"} under ${LC(c) ? "letter of credit" : "contract"} No. ${b?.number ?? "______"}, for ${paperMoneyText(a.amount, a.currency)}.`,
        "Send them by courier and credit the proceeds to our account below.",
        `Customer: ${c.customer.name}.`,
      ],
      bank: c.settings.company.bankDetails || null,
      // Only we sign it: one signature block, ours.
      signatures: { left: `For and on behalf of · ${c.company.name}`, right: "" },
    },
  };
}

function customerStatement(c: PaperCtx): Built {
  const s = c.statement ?? { orders: [], payments: [] };
  const mine = s.orders.filter((x) => x.currency === c.o.currency);
  const due = mine.reduce((t, x) => t + toMinor(x.due), 0) / 100;
  const chargedMinor = mine.reduce((t, x) => t + toMinor(x.charged), 0);
  const anyCharged = s.orders.some((x) => toMinor(x.charged) > 0);
  return {
    checks: [
      check(
        "orders",
        "Orders",
        `${s.orders.length} order${s.orders.length === 1 ? "" : "s"} · ${s.payments.length} payment${s.payments.length === 1 ? "" : "s"}`,
        s.orders.length > 0,
        { required: true },
      ),
    ],
    doc: {
      date: c.today,
      meta: [{ label: "Currency", value: c.o.currency }],
      heading: null,
      columns: [
        { key: "no", label: "No.", width: 32 },
        { key: "item", label: "Order" },
        { key: "date", label: "Date", width: 76 },
        { key: "total", label: "Total", width: 84, align: "right" },
        // Expenses charged to the customer are part of what they owe: shown when there are any.
        ...(anyCharged ? [{ key: "charged", label: "Charged", width: 76, align: "right" as const }] : []),
        { key: "received", label: "Received", width: 84, align: "right" },
        { key: "due", label: "Due", width: 84, align: "right" },
      ],
      rows: s.orders.map((x, i) => ({
        no: String(i + 1),
        item: x.refNo,
        date: date(x.orderedOn),
        total: money(x.total, x.currency),
        ...(anyCharged ? { charged: money(x.charged, x.currency) } : {}),
        received: money(x.received, x.currency),
        due: money(x.due, x.currency),
      })),
      sums: [],
      total: {
        label: chargedMinor > 0 ? `Balance due (incl. ${formatMinor(chargedMinor, c.o.currency)} charged)` : `Balance due`,
        amount: due.toFixed(2),
        currency: c.o.currency,
      },
      foot: null,
      boxTitle: "Payments received",
      bullets: s.payments.length
        ? s.payments.slice(-15).map((p) => ({
            label: `${paperDateText(p.paidOn)} · ${p.refNo}:`,
            value: Number(p.bankCharges)
              ? `${paperMoneyText(p.amount, p.currency)} + ${paperMoneyText(p.bankCharges, p.currency)} bank charges`
              : money(p.amount, p.currency),
          }))
        : ["No payments yet."],
      bank: c.settings.company.bankDetails || null,
      signatures: null,
    },
  };
}

export const BUILDERS: Record<PaperKind, (c: PaperCtx) => Built> = {
  "sales-contract": salesContract,
  "payment-request": paymentRequest,
  "payment-receipt": paymentReceipt,
  "customer-statement": customerStatement,
  "purchase-order": purchaseOrder,
  "fat-report": (c) => report(c),
  "commercial-invoice": commercialInvoice,
  "shipping-advice": shippingAdvice,
  "bill-of-exchange": billOfExchange,
  "beneficiary-certificate": beneficiaryCertificate,
  "bank-cover-letter": coverLetter,
  "delivery-note": deliveryNote,
  "sat-certificate": satCertificate,
};

/** The lines still without an HS code (the Make page asks for each). */
export const hsMissing = (c: PaperCtx) => hsOf(c).missing;
