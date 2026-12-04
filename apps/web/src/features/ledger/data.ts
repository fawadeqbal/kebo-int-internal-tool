import "server-only";
import { api } from "@/lib/api";
import type { LedgerAccounts, LedgerAgeing, LedgerEntries, LedgerEntry, LedgerStatement } from "@/lib/types-ledger";

/* What the ledger pages read: each read written once. A party's ledger is in lib/reads.ts (a customer's and a
 * supplier's pages read it too). */

type Query = Parameters<typeof api.get>[1];

/** One entry of the ledger, with its rows and the document behind it. */
export const ledgerEntryOf = (id: string) => api.get<LedgerEntry>(`/ledger/entries/${id}`);
/** The ledger's entries, a page of them, for a search. */
export const ledgerEntries = (query: Query) => api.get<LedgerEntries>("/ledger/entries", query);
/** The accounts and their balances (`to`: as on that day), with the main currency. */
export const ledgerAccounts = (query?: Query) => api.get<LedgerAccounts>("/ledger/accounts", query);
/** A party's or an account's balance in one currency. */
export type BalanceRow = { account: string; kind: "customer" | "supplier" | "account" | "person"; id: string | null; label: string; currency: string; in: string; out: string; balance: string };
/** Every party's and account's balance. */
export const ledgerBalances = () => api.get<BalanceRow[]>("/ledger/balances");
/** What is owed, by how late (receivable or payable). */
export const ledgerAgeing = (side: string) => api.get<LedgerAgeing>("/ledger/ageing", { side });
/** A party's statement for a span, as it prints (`no`: an issued one's number). */
export const ledgerStatementOf = (kind: string, id: string, query: Query) => api.get<LedgerStatement>(`/ledger/parties/${kind}/${id}/statement`, query);
