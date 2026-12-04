import { Prisma } from "@kebo/database";
import {
  isLeadFrom,
  leadWords,
  numberQuoteLines,
  offerTermsOf,
  type Incoterm,
} from "@kebo/shared";

/** Incoterms whose place is at the supplier's end (its works or its port): there the offer's place is ours too. */
export const AT_THE_SUPPLIER = new Set<Incoterm>(["EXW", "FCA", "FAS", "FOB"]);

/** NUMERIC(14,2) can hold up to this; totals above it are refused with a clear message. */
export const MAX_TOTAL_MINOR = 999_999_999_999_99;

/** Lines with what is needed to number them (supplier parts, or the customer's item parts). */
export const numberedLineInclude = {
  // (Its price now, too: a quotation says when the offer's price changed after it was made.)
  supplierQuoteLine: { select: { parentId: true, unitPrice: true } },
  requestedItem: { select: { parentId: true } },
} satisfies Prisma.QuoteLineInclude;

export const revisionInclude = {
  options: {
    orderBy: { sortOrder: "asc" },
    include: {
      supplierQuote: {
        select: {
          id: true,
          currency: true,
          supplier: { select: { id: true, name: true } },
          // What the supplier gives (its terms now), beside what this option promises the customer.
          leadTime: true,
          leadDays: true,
          leadFrom: true,
          paymentParts: true,
          advancePercent: true,
          warranty: true,
          warrantyMonths: true,
          warrantyFrom: true,
          // A quotation is never valid longer than the supplier's prices (canvas "From the supplier offer to the quotation").
          validUntil: true,
        },
      },
      lines: { orderBy: { sortOrder: "asc" }, include: numberedLineInclude },
      costs: true,
    },
  },
} satisfies Prisma.QuotationRevisionInclude;

export type RevisionRow = Prisma.QuotationRevisionGetPayload<{ include: typeof revisionInclude }>;

export type OptionRow = RevisionRow["options"][number];

/** "1", "2", "2.1" for one option's lines (or an order's, through their quotation lines). */
export function numbersOf(lines: Prisma.QuoteLineGetPayload<{ include: typeof numberedLineInclude }>[]) {
  return numberQuoteLines(
    lines.map((l) => ({
      id: l.id,
      supplierQuoteLineId: l.supplierQuoteLineId,
      supplierParentId: l.supplierQuoteLine?.parentId ?? null,
      requestedItemId: l.requestedItemId,
      itemParentId: l.requestedItem?.parentId ?? null,
    })),
  );
}

/** The customer as it is now (name, address, tax and registration numbers, the deal's contact): see orders/buyer. */

/** A supplier offer's terms as facts (design "terms that travel"): see @kebo/shared offerTermsOf. */
export const supplierTerms = offerTermsOf;

/** An option's lead time as stored: its days and moment with the words worked out from them, or its words alone. */
export function optionLead(o: { leadDays?: number | null; leadFrom?: string | null; leadTime: string | null }) {
  if (o.leadDays === null || o.leadDays === undefined) return { leadDays: null, leadFrom: null, leadTime: o.leadTime };
  const from = isLeadFrom(o.leadFrom) ? o.leadFrom : "after_payment";
  return { leadDays: o.leadDays, leadFrom: from, leadTime: leadWords(o.leadDays, from, "customer") };
}

/**
 * Any number of quotations per deal, A, B, C… (QUO-2026-0531-B), each with revisions R1, R2… A revision offers
 * one or more options (older quotations have several; a quotation from one supplier offer has one): an option is
 * one supplier's whole offer — its lines exactly as the supplier gave them, locked — with our prices, discount,
 * lead time and charges. (Without supplier prices, an option is the customer's items priced by hand.) A revision
 * is edited only as a draft; sending freezes it; the customer accepts exactly one option, which becomes the order.
 */
/** Where a first revision's starting values came from (said under each field; all of them can be changed). */
export interface DraftFrom {
  customer: string | null;
  /** The customer's own currency, or the company's (Settings). */
  currency: "customer" | "settings";
  /** Incoterm and place: from the last quotation sent to this customer, or the company's usual (Settings). */
  delivery: "last_quotation" | "settings";
  /** That quotation's inquiry number. */
  lastQuotation: string | null;
}
