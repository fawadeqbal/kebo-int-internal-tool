import { decimalToMinor, fromDbDate, type Prisma } from "@kebo/database";
import {
  isLeadFrom,
  isWarrantyFrom,
  leadWords,
  warrantyLine,
} from "@kebo/shared";
import { type ISODate } from "@kebo/utils";
import { reachedOn } from "../billing/api";

/**
 * An order is Confirmed → In production → Shipped → Done, moved one button at
 * a time. Nothing blocks a move: a warning (no deposit yet, money still due)
 * asks the person to confirm, and every move is kept in the order's history.
 */
/** What was agreed with the customer as an order keeps it (and its quotation's, to tell a change from it). */
export type AgreedOrder = {
  termsCopied: boolean;
  orderedOn: Date;
  portOfDischarge: string | null;
  leadDays: number | null;
  leadFrom: string | null;
  shipByTyped: boolean;
  warrantyMonths: number | null;
  warrantyFrom: string | null;
  warrantyWords: string | null;
  deliveryConditions: string | null;
  paymentConditions: string | null;
  conditionsNotes: string | null;
  revision: {
    portOfDischarge: string | null;
    warrantyMonths: number | null;
    warrantyFrom: string | null;
    warranty: string | null;
    deliveryTerms: string | null;
    paymentTerms: string | null;
    notes: string | null;
    options: { status: string; leadTime: string | null; leadDays?: number | null; leadFrom?: string | null }[];
  };
};

/** The words an order's history says when what was agreed with the customer changes (and counts them by). */
export const AGREED_CHANGED = "what was agreed with the customer changed";

/** What was agreed, as the history keeps it: one key per field, choices in words. */
export function agreedSnapshot(a: {
  incotermPlace: string | null;
  portOfDischarge: string | null;
  leadDays: number | null;
  leadFrom: string | null;
  warrantyMonths: number | null;
  warrantyFrom: string | null;
  warranty: string | null;
  deliveryConditions: string | null;
  paymentConditions: string | null;
  notes: string | null;
  shipBy: string | null;
}) {
  return {
    incotermPlace: a.incotermPlace,
    portOfDischarge: a.portOfDischarge,
    leadTime: a.leadDays === null ? null : leadWords(a.leadDays, a.leadFrom, "customer"),
    warranty: warrantyLine({ warrantyMonths: a.warrantyMonths, warrantyFrom: isWarrantyFrom(a.warrantyFrom) ? a.warrantyFrom : null, warranty: a.warranty }),
    deliveryConditions: a.deliveryConditions,
    paymentConditions: a.paymentConditions,
    notes: a.notes,
    shipBy: a.shipBy,
  };
}

/**
 * How ship by came about (design "terms that travel"): typed by hand; worked out from the day the deposit was in
 * (or waiting for it), or from the order; waiting for the drawings. Null: nothing to say (an older order, no lead time).
 */
export function shipByFromOf(o: {
  termsCopied: boolean;
  shipByTyped: boolean;
  shipBy: Date | null;
  leadDays: number | null;
  leadFrom: string | null;
  orderedOn: Date;
  receivables: { amount: Prisma.Decimal; part: string | null }[];
  allocations: { amount: Prisma.Decimal; bankCharges: Prisma.Decimal; on: Date }[];
}): { by: "typed" } | { by: "deposit"; on: ISODate | null } | { by: "order"; on: ISODate } | { by: "drawings" } | null {
  if (o.shipByTyped && o.shipBy) return { by: "typed" };
  if (!o.termsCopied || o.leadDays === null) return null;
  if (o.leadFrom === "after_order") return { by: "order", on: fromDbDate(o.orderedOn) };
  if (o.leadFrom === "after_drawings") return { by: "drawings" };
  return { by: "deposit", on: depositInOn(o) };
}

/** The day the plan's deposit was in, paid in full (null: not yet, or no deposit). */
export function depositInOn(o: { receivables: { amount: Prisma.Decimal; part: string | null }[]; allocations: { amount: Prisma.Decimal; bankCharges: Prisma.Decimal; on: Date }[] }): ISODate | null {
  const depositMinor = o.receivables.filter((r) => r.part === "deposit").reduce((t, r) => t + decimalToMinor(r.amount), 0);
  return depositMinor > 0 ? reachedOn(o.allocations, depositMinor) : null;
}

/**
 * Agreed with the customer (design "terms that travel"): the order's own copy (taken when the quotation was
 * accepted, changed on the order after), else (an older order) its quotation's; and the quotation's beside it.
 */
export function agreedView(o: AgreedOrder) {
  const option = o.revision.options.find((x) => x.status === "accepted") ?? o.revision.options[0];
  const quoted = {
    portOfDischarge: o.revision.portOfDischarge,
    leadDays: option?.leadDays ?? null,
    leadFrom: isLeadFrom(option?.leadFrom) ? option!.leadFrom! : null,
    leadTime: option?.leadTime ?? null,
    warrantyMonths: o.revision.warrantyMonths,
    warrantyFrom: isWarrantyFrom(o.revision.warrantyFrom) ? o.revision.warrantyFrom : null,
    warranty: o.revision.warranty,
    deliveryConditions: o.revision.deliveryTerms,
    paymentConditions: o.revision.paymentTerms,
    notes: o.revision.notes,
  };
  const own = o.termsCopied
    ? {
        portOfDischarge: o.portOfDischarge,
        leadDays: o.leadDays,
        leadFrom: isLeadFrom(o.leadFrom) ? o.leadFrom : null,
        leadTime: o.leadDays === null ? quoted.leadTime : leadWords(o.leadDays, o.leadFrom, "customer"),
        warrantyMonths: o.warrantyMonths,
        warrantyFrom: isWarrantyFrom(o.warrantyFrom) ? o.warrantyFrom : null,
        warranty: o.warrantyWords,
        deliveryConditions: o.deliveryConditions,
        paymentConditions: o.paymentConditions,
        notes: o.conditionsNotes,
      }
    : { ...quoted, portOfDischarge: o.portOfDischarge ?? quoted.portOfDischarge };
  return {
    /** The order has its own copy (false: an order made before it was kept; shown from its quotation). */
    copied: o.termsCopied,
    ...own,
    /** The warranty as the papers print it. */
    warrantyLine: warrantyLine({ warrantyMonths: own.warrantyMonths, warrantyFrom: own.warrantyFrom, warranty: own.warranty }),
    /** Ship by was typed by hand (the lead time no longer moves it). */
    shipByTyped: o.shipByTyped,
    quoted: { ...quoted, warrantyLine: warrantyLine(quoted) },
  };
}
