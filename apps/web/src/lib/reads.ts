import "server-only";
import { api } from "./api";
import type { DealDetail, DealRow, Paged } from "./types";
import type { OrderRow } from "./types-orders";
import type { ExpenseList } from "./types-money";
import type { LedgerParty } from "./types-ledger";
import type { OrderGroups, SupplierGroups } from "./types-facts";
import type { AuditRow, Owed, RoleRow, TwoStepStatus } from "./types-people";
import type { SubmissionList } from "./types-approvals";
import type { AccountOption } from "@/components/money/accounts";
import type { SearchResult } from "@kebo/shared";
import type { FollowUpList } from "./types-notes";
import type { HomeDashboard, HomeFigures, Receivables, Reminders } from "./types-insights";

/*
 * Reads that more than one area makes (a customer's, a supplier's or a person's pages, Reports, Finance), and those
 * of Home and Needs you (pages with no area folder of their own), each written once. A read only one area makes
 * lives in its own features/<area>/data.ts.
 */

type Query = Parameters<typeof api.get>[1];

/** One inquiry as its pages show it (read as it is: a page that must have it uses dealOf). */
export const dealDetailOf = (id: string) => api.get<DealDetail>(`/inquiries/${id}`);

/** Orders as a list (open, closed, a customer's, the latest few). */
export const orderList = (query?: Query) => api.get<OrderRow[]>("/orders", query);

/** Orders a page at a time, with how many there are in each status and stage for the same search. */
export const orderPage = <K extends string = string>(query: Query) =>
  api.get<Paged<OrderRow & { purchaseOrders?: string[] }> & { counts: Record<K, number> }>("/orders/page", query);

/** Every customer's name (`with: "orders"`: only those with an order), for a filter or a picker. */
export const customerNameList = (query?: Query) => api.get<{ id: string; name: string }[]>("/customers/names", query);

/** Deals (inquiries), a page of them, with how many there are in each stage for the same search. */
export const dealRows = (query: Query) => api.get<Paged<DealRow> & { counts: Record<string, number> }>("/inquiries", query);

/** Follow-ups, a page of them (an inquiry's, an order's, someone's, or the company's). */
export const followUpList = (query: Query) => api.get<FollowUpList>("/follow-ups", query);

/** Costs (expenses), a page of them. */
export const expenseList = (query: Query) => api.get<ExpenseList>("/expenses", query);

/** A party's ledger (a customer, a supplier, a person): its rows and balances between two days. */
export const ledgerParty = (kind: string, id: string, query?: Query) => api.get<LedgerParty>(`/ledger/parties/${kind}/${id}`, query);

/** One of Insights' facts (orders/groups, suppliers/groups, owed…), as its endpoint answers it. */
export const facts = <T>(path: string, query?: Query) => api.get<T>(`/insights/facts/${path}`, query);

/** What was sold, grouped (by company, customer, supplier, person; per month or for the whole span). */
export const orderGroups = (query: Query) => facts<OrderGroups>("orders/groups", query);

/** What was bought from suppliers, grouped (by supplier, per month or for the whole span). */
export const supplierGroups = (query: Query) => facts<SupplierGroups>("suppliers/groups", query);

/** What customers owe us (receivable) or we owe suppliers (payable), party by party. */
export const owed = (side: "receivable" | "payable") => facts<Owed>("owed", { side });

/** What customers owe us now, customer by customer and order by order (Home, Money › Due). */
export const receivables = () => api.get<Receivables>("/money/receivables");

/** What needs this person (`all`: everyone's, for Needs you). */
export const reminders = (query?: Query) => api.get<Reminders>("/reminders", query);

/** How many submissions wait for a manager, and how many were sent back to this person (`mine`). */
export const submissionCounts = (query: Query) => api.get<{ counts: { pending: number; sent_back: number } }>("/submissions", query);

/** Home's figures for the month. */
export const homeFigures = () => api.get<HomeFigures>("/insights/home");

/** Home's board for someone without Insights. */
export const dashboardOf = () => api.get<HomeDashboard>("/dashboard");

/** The money accounts a form that records money chooses from (the short list). */
export const moneyAccountChoices = () => api.get<AccountOption[]>("/money/accounts", { choose: "true" });

/** Submissions waiting for a manager (payments and costs staff sent), a page of them. */
export const submissionList = (query: Query) => api.get<SubmissionList>("/submissions", query);

/** This person's unread alerts, counted (the menu's bell). */
export const unreadAlerts = () => api.get<{ unread: number }>("/notifications", { take: 1 });

/** The roles: built in and the company's own. */
export const roleList = () => api.get<RoleRow[]>("/roles");

/** The activity log, a page of it, with how many of each kind for the same search. */
export const auditPage = (query: Query) => api.get<Paged<AuditRow> & { counts: Record<string, number> }>("/audit", query);

/** Whether this person's two-step sign-in is on (and set up). */
export const twoStepStatus = () => api.get<TwoStepStatus>("/me/two-step");

/** Search across the company's records. */
export const search = (query: Query) => api.get<SearchResult>("/search", query);

/** Each person's monthly sales targets for a year, with who can have one (Reports › Set targets, a person's page). */
export const personTargets = (year: number | string) =>
  api.get<{ people: { id: string; name: string }[]; targets: { month: string; userId: string; amount: string }[] }>("/insights/targets/people", {
    year,
  });
