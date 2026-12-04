import "server-only";
import type { PaymentList, PaymentRecordKind, PaymentView } from "@kebo/shared";
import { api } from "@/lib/api";
import { customerNameList, orderList } from "@/lib/reads";
import type { CustomerPayments, CashBook, ExpenseView, OpenBills, RepeatingCosts, ToPayList } from "@/lib/types-money";
import type { ExpenseChoices } from "@/components/money/cost-window";
import type { AccountRow } from "@/features/money/components/cash-forms";

/* What the money pages read (Treasury, the cash book, Record payment): each read written once. */

/** The company's money accounts (cash, bank), with their balances. */
export const moneyAccounts = () => api.get<AccountRow[]>("/money/accounts");
/** The cash book: one account's (or all accounts') movements in a period. */
export const cashBookOf = (query: Parameters<typeof api.get>[1]) => api.get<CashBook>("/money/cash-book", query);
/** Payments, a page of them, for a search (Money › Payments). */
export const paymentList = (query: Parameters<typeof api.get>[1]) => api.get<PaymentList>("/treasury/payments", query);
/** One day's payments, one row: enough to know whether this person may record money. */
export const paymentsOn = (day: string) => paymentList({ pageSize: 1, from: day, to: day });
/** One payment as its page shows it. */
export const paymentOf = (kind: PaymentRecordKind, id: string) => api.get<PaymentView>(`/treasury/payments/${kind}/${id}`);
/** One cost (expense), to change it. */
export const expenseOf = (id: string) => api.get<ExpenseView>(`/expenses/${id}`);
/** The costs that come every month, and this month's proposed ones. */
export const repeatingCosts = () => api.get<RepeatingCosts>("/expenses/repeating");
/** What is due to suppliers and others, to pay. */
export const toPayList = () => api.get<ToPayList>("/billing/to-pay");
/** Bills not paid yet. */
export const openBills = () => api.get<OpenBills>("/money/bills");
/** The open orders, to pick the one a payment is for. */
export const openOrders = () => orderList({ status: "open" });
/** What a cost can be put on (orders, deals, people…). */
export const expenseTargets = () => api.get<ExpenseChoices>("/expenses/targets");
/** A customer's orders and what each still owes. */
export const customerPaymentsOf = (customerId: string) => api.get<CustomerPayments>("/payments", { customerId });
/** Every customer's name, to say whose money it is. */
export const customerNames = () => customerNameList();
