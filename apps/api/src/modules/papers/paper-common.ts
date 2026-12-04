import { purchasesWithEntry, decimalToMinor, fromDbDateOrNull, livePartsWithEntry, type Prisma, routeOf } from "@kebo/database";
import { documentTotals, formatMinor, fromMinor } from "@kebo/money";
import {
  orderPaymentSentence,
  portsOf as portsOfOrder,
  leadWords,
  warrantyLine,
  type PaperCell,
  type PaperCheck,
  type PaperColumn,
  type PaperDoc,
  type PaperFixField,
  type PaperOptions,
  type Settings,
  paperDetailsOf,
  hsFor,
  hsMismatch,
} from "@kebo/shared";
import type { ISODate } from "@kebo/utils";
import { orderLineNumbers } from "../orders/orders.service";
import { fxOf, positionOf as orderPositionOf } from "../billing/api";
import { termsOf } from "../billing/api";
import { quotedTermsPrinted } from "../orders/order-docs";
import { SHIPMENT_ORDER, shipFacts } from "../orders/shipment-facts";
import { readySelect } from "@kebo/database";
import { figuresOf, optionFigures } from "../quotations/revision-figures";
import { offerTermsSelect, poTermsSelect } from "../flow/supplier-terms";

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

export const has = (c: PaperCtx, f: string) => !c.features || c.features.includes(f);

export const money = (amount: string | number, currency: string): PaperCell => ({ money: Number(amount).toFixed(2), currency });

export const qty = (q: Prisma.Decimal | string | number, unit?: string | null): PaperCell => ({ qty: String(Number(q.toString())), unit });

export const date = (d: string | null | undefined): PaperCell => (d ? { date: d } : null);

export const bullets = (text: string | null | undefined) =>
  (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\d+[.)]|[-•*])\s*/, "").trim())
    .filter(Boolean);

/**
 * The warranty the papers print: the one on this order's quotation (its months from a moment and what it
 * covers, or an older quotation's words), else the company's usual one (Settings).
 */
export const warrantyOf = (c: PaperCtx) => {
  const own = agreedOf(c.o).warranty;
  return own ? (/^warranty/i.test(own) ? own : `Warranty: ${own}`) : c.settings.sales.warrantyTerms;
};

export function check(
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

export const COL = {
  no: { key: "no", label: "Item", width: 32 } satisfies PaperColumn,
  item: { key: "item", label: "Description" } satisfies PaperColumn,
  hs: { key: "hs", label: "HS code", width: 58 } satisfies PaperColumn,
  qty: { key: "qty", label: "Quantity", width: 56 } satisfies PaperColumn,
  price: { key: "price", label: "Unit price", width: 70, align: "right" } satisfies PaperColumn,
  amount: { key: "amount", label: "Amount", width: 80, align: "right" } satisfies PaperColumn,
};

export const BANK_ROUTE = (c: PaperCtx) => routeOf(c.o) === "letter_of_credit" || routeOf(c.o) === "bank_contract";

export const LC = (c: PaperCtx) => routeOf(c.o) === "letter_of_credit";

export const lcWord = (c: PaperCtx) => (LC(c) ? "LC" : "Contract");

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
export const chargedLine = (chargedMinor: number, currency: string) =>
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
export const quotedTerms = (c: PaperCtx) => (quotedTermsPrinted(c.o) ? bullets(agreedOf(c.o).paymentConditions) : []);

/** The shipment the papers speak of (Shipment 1), shipped on (the earliest departure), its B/L and container. */
export const shipOf = (c: PaperCtx) => shipFacts(c.o.shipments);

/** The ports: Shipment 1's, else from the terms (loading at the Incoterm place for E/F terms, discharge there for C/D terms, unless the order names its destination). */
export function portsOf(c: PaperCtx) {
  const p = portsOfOrder(c.o, shipOf(c).primary);
  return { pol: p.portOfLoading, pod: p.portOfDischarge };
}

/**
 * The details under the title (design "papers in the customer's format", 25 Nov 2026): shipper, buyer, the bank
 * by the payment route (`withBank`: not on the contract, which the LC is opened against) and the shipping.
 */
export function detailsOf(c: PaperCtx, withBank: boolean) {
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

export const totalLabel = (c: PaperCtx) => `Total ${c.o.incoterm}${c.o.incotermPlace ? ` ${c.o.incotermPlace}` : ""}`;

/** The goods with what each paper shows of them: number, item, HS code, quantity, prices. */
export function itemRows(c: PaperCtx, onlyGoods = false) {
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
export function hsOf(c: PaperCtx) {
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

export const buyerCheck = (c: PaperCtx) => check("buyer", "Buyer and address", c.customer.name, !!c.customer.name, { required: true });

export const linesCheck = (c: PaperCtx, n = c.o.lines.length) =>
  check("lines", "Items", `from the order's item table · ${n} item${n === 1 ? "" : "s"}`, n > 0, { required: true });

export function totalsOf(c: PaperCtx) {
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
