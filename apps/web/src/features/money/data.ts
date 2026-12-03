import "server-only";
import type { PaymentList } from "@kebo/shared";
import { api } from "@/lib/api";
import type { CustomerPayments, CashBook } from "@/lib/types-money";
import type { OrderRow } from "@/lib/types-orders";
import type { ExpenseChoices } from "@/components/money/cost-window";
import type { AccountRow } from "@/features/money/components/cash-forms";

/* What the money pages read (Treasury, the cash book, Record payment): each read written once. */

/** The company's money accounts (cash, bank), with their balances. */
export const moneyAccounts = () => api.get<AccountRow[]>("/money/accounts");
/** The cash book: one account's (or all accounts') movements in a period. */
export const cashBookOf = (query: Parameters<typeof api.get>[1]) => api.get<CashBook>("/money/cash-book", query);
/** One day's payments, one row: enough to know whether this person may record money. */
export const paymentsOn = (day: string) => api.get<PaymentList>("/treasury/payments", { pageSize: 1, from: day, to: day });
/** The open orders, to pick the one a payment is for. */
export const openOrders = () => api.get<OrderRow[]>("/orders", { status: "open" });
/** What a cost can be put on (orders, deals, people…). */
export const expenseTargets = () => api.get<ExpenseChoices>("/expenses/targets");
/** A customer's orders and what each still owes. */
export const customerPaymentsOf = (customerId: string) => api.get<CustomerPayments>("/payments", { customerId });
/** Every customer's name, to say whose money it is. */
export const customerNames = () => api.get<{ id: string; name: string }[]>("/customers/names");
