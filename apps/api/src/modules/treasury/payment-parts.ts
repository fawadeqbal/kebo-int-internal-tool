import { decimalToMinor, fileOf, fromDbDate, liveFile, type Prisma } from "@kebo/database";
import { type Minor } from "@kebo/money";
import {
  type PaymentKind,
  type PaymentMethod,
} from "@kebo/shared";
import { type ISODate } from "@kebo/utils";
import { fileView } from "./payment-file-view";
import { positionOf, type PositionFacts, type MoneyCtx } from "../billing/api";

export type Live = { amount: Prisma.Decimal; bankCharges: Prisma.Decimal };

/** Where the order stands with these parts (orderPosition: what was charged to the customer can be paid too). */
export const settledOf = (o: Omit<PositionFacts, "allocations">, allocations: Live[], fx: MoneyCtx) => positionOf({ ...o, allocations }, fx);

/** What arrived, before it is split over orders. */
export interface Arrived {
  receivedMinor: Minor;
  receivedCurrency: string;
  /** The orders' currency. */
  currency: string;
  /** Units of the received currency per one unit of the orders' currency. */
  rate: number;
  accountId: string | null;
  paidOn: ISODate;
  method: PaymentMethod;
  reference: string | null;
  paidByName: string | null;
  note: string | null;
}

/** One order's part of a transfer. */
export interface Part {
  order: { id: string; refNo: string; customerId: string; inquiry: { assigneeId: string | null } };
  kind: PaymentKind;
  amountMinor: Minor;
  bankChargesMinor: Minor;
}

/** An order's part with its payment entry, as the order's money shows it. */
export const withMovement = {
  movement: {
    include: {
      account: { select: { id: true, name: true } },
      files: liveFile,
      allocations: { where: { later: false }, select: { id: true, amount: true } },
    },
  },
} satisfies Prisma.AllocationInclude;

export type PartRow = Prisma.AllocationGetPayload<{ include: typeof withMovement }>;

/**
 * Part of one transfer that pays more than this (other orders, or left as credit): changed and removed as the
 * whole transfer. Its id then is the movement's ("receiptId", as the screens call it).
 */
export const transferOf = (a: PartRow) =>
  !a.later && (a.movement.allocations.length !== 1 || decimalToMinor(a.movement.allocatable) !== decimalToMinor(a.amount))
    ? a.movementId
    : null;

/** The money facts of an order's part as the screens show them: from its payment entry, or from credit. */
export function partView(a: PartRow) {
  const m = a.movement;
  return {
    id: a.id,
    receiptNo: a.receiptNo,
    kind: a.kind,
    amount: a.amount.toFixed(2),
    bankCharges: a.bankCharges.toFixed(2),
    currency: m.allocCurrency,
    receivedAmount: a.later ? a.amount.toFixed(2) : a.share.toFixed(2),
    receivedCurrency: a.later ? m.allocCurrency : m.currency,
    rate: a.later ? 1 : Number(m.rate),
    paidByName: a.later ? null : m.paidByName,
    receiptId: transferOf(a),
    paidOn: fromDbDate(a.on),
    method: (a.later ? "credit" : m.method) as PaymentMethod,
    reference: a.later ? null : m.reference,
    note: a.later ? (a.note ?? "Paid from the customer's credit") : m.note,
    account: a.later ? null : m.account,
    file: a.later ? null : fileView(fileOf(m.files)),
    /** When its entry last changed: a change sends it back (If-Match), so it never overwrites someone else's. */
    updatedAt: m.updatedAt,
  };
}
