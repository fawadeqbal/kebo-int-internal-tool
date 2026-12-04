import { decimalToMinor, Prisma } from "@kebo/database";
import { fromMinor, type Minor } from "@kebo/money";
import {
  type LedgerPartyKind,
} from "@kebo/shared";
import { type ISODate } from "@kebo/utils";

export type Row = Prisma.LedgerEntryGetPayload<object>;

/** "By account" in the order of the board: money, who owes us and whom we owe, then sales, costs and the rest. */
export const GROUP_ORDER = [
  "Money",
  "Customers",
  "Customer credit",
  "Suppliers",
  "Staff (to repay)",
  "Sales",
  "Goods cost",
  "Expenses",
  "Expenses recovered",
  "Exchange difference",
  "Opening balances",
];

export interface EntriesQuery {
  from?: ISODate;
  to?: ISODate;
  type?: string;
  account?: string;
  customerId?: string;
  supplierId?: string;
  userId?: string;
  orderId?: string;
  currency?: string;
  /** Rows reversed and the rows that reverse them (default: shown). */
  removed: boolean;
  /** One line per posting's side that leads it (the debit: "Bank Alfalah USD → Lahore Pharma"). */
  lead: boolean;
  page: number;
  pageSize: number;
}

export const minor = (d: Prisma.Decimal | string | number | null | undefined) =>
  d === null || d === undefined ? 0 : decimalToMinor(d as Prisma.Decimal);

export const money = (m: Minor) => fromMinor(m);

/** The sign of a party's balance: what a customer owes us (debit − credit); what we owe a supplier or a person (credit − debit). */
export const partySign = (kind: LedgerPartyKind) => (kind === "customer" ? 1 : -1);

export const partyAccount = (kind: LedgerPartyKind, id: string) => `${kind}:${id}`;

/**
 * A statement counter's key keeps the kind it was first given: "factory" for a supplier (its numbers were issued).
 * Never renamed.
 */
export const statementKey = (kind: LedgerPartyKind, id: string, year: number) => `statement-${kind === "supplier" ? "factory" : kind}-${id}-${year}`.slice(0, 50);

export interface AgeingItem {
  orderId: string | null;
  refNo: string | null;
  label: string;
  dueOn: ISODate | null;
  currency: string;
  amount: Minor;
  base: Minor;
}
