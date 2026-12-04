import "server-only";
import { cache } from "react";
import { api } from "./api";
import { load } from "./session";
import type { CustomerDetail, SupplierDetail } from "./types-people";
import type { CustomerAccount, CustomerPayments, Payable } from "./types-money";

import type { Note } from "./types-notes";
import { part } from "@/lib/part";

/**
 * A customer's or supplier's data, fetched once per request: the record's layout (header, figures, tab
 * counts) and each tab ask for the same things.
 */
/** One customer as their pages show them (read as it is: a page that must have it uses customerOf). */
export const customerDetailOf = (id: string) => api.get<CustomerDetail>(`/customers/${id}`);
export const customerOf = cache((id: string) => load(() => customerDetailOf(id)));
/** Where a customer's money went: what they paid, what it covered, what was spent on them (the customer's pages, a deal's Costs). */
export const customerAccountOf = (id: string) => api.get<CustomerAccount>(`/customers/${id}/account`);
/** What the customer paid and still owes, order by order (null when it cannot be read). */
/** Their orders' money (null: this person may not see it; a Failed: it could not be read, and the parts using it say so). */
export const customerPaymentsOf = cache((id: string) => part("their payments", () => api.get<CustomerPayments>("/payments", { customerId: id })));

/** One supplier as its pages show it (read as it is: a page that must have it uses supplierOf). */
export const supplierDetailOf = (id: string) => api.get<SupplierDetail>(`/suppliers/${id}`);
export const supplierOf = cache((id: string) => load(() => supplierDetailOf(id)));
/** What we still owe this supplier (Finance › Payables, one row per supplier and currency); a Failed: not read, and the tab says so. */
export const supplierPayablesOf = cache((id: string) => part("what we still owe them", () => api.get<Payable[]>("/money/payables", { supplier: id })));
/** The record's notes and calls; a Failed: not read, and the list says so (never "No notes yet"). */
export const partyNotesOf = cache((kind: "customers" | "suppliers", id: string) => part("the notes", () => api.get<Note[]>(`/${kind}/${id}/notes`)));
