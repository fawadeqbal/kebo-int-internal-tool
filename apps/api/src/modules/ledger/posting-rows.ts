import { type Minor } from "@kebo/money";
import { type LedgerSource } from "@kebo/shared";
import { type ISODate } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import {
} from "./rules";

export type Db = PrismaService["db"] | Tx;

/** A document to post: one of the ledger's sources, or "everything on this order". */
export type LedgerRef = { type: LedgerSource | "order_all"; id: string };

export interface PostOptions {
  /** Who saved the document (null: the system, e.g. the rebuild). */
  userId: string | null;
  /** Why it was changed or removed, as the person said (on the correction). */
  reason?: string | null;
}

/** What one call wrote. */
export interface PostResult {
  postings: number;
  rows: number;
  /** Documents whose rows were posted for the first time, corrected, or reversed. */
  posted: number;
  corrected: number;
  reversed: number;
}

export interface Existing {
  id: string;
  sourceType: string;
  sourceId: string;
  part: string;
  date: ISODate;
  ref: string;
  account: string;
  currency: string;
  rate: string | null;
  orderId: string | null;
  customerId: string | null;
  supplierId: string | null;
  userId: string | null;
  moneyAccountId: string | null;
  debit: Minor;
  credit: Minor;
  debitBase: Minor;
  creditBase: Minor;
  reversesId: string | null;
}

/** A row about to be written. */
export interface NewRow extends Omit<Existing, "sourceType" | "sourceId"> {
  type: string;
  memo: string;
  reason: string | null;
}

export interface Posting {
  sourceType: string;
  sourceId: string;
  rows: NewRow[];
}

export const key = (r: {
  account: string;
  currency: string;
  orderId?: string | null;
  customerId?: string | null;
  supplierId?: string | null;
  userId?: string | null;
  moneyAccountId?: string | null;
}) => [r.account, r.currency, r.orderId ?? "", r.customerId ?? "", r.supplierId ?? "", r.userId ?? "", r.moneyAccountId ?? ""].join("|");

export const isFx = (sourceType: string) => sourceType === "fx_order" || sourceType === "fx_supplier";

/** The lines a comparison looks at: not the exchange-difference line that only balances a posting in the main currency. */
export const primary = (sourceType: string, account: string) => isFx(sourceType) || account !== "fx_diff";

/** Rebuild order on one day: the order first, then what it is owed and paid, then accounts' openings. */
export const SOURCE_ORDER: Record<LedgerSource, number> = {
  order: 0,
  purchase_order: 1,
  movement: 2,
  allocation: 3,
  expense: 5,
  account: 7,
  fx_order: 8,
  fx_supplier: 8,
};

export interface Touched {
  orders: Set<string>;
  supplierParts: Set<string>;
  accounts: Set<string>;
}
