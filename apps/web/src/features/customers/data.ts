import "server-only";
import { api } from "@/lib/api";
import type { Paged } from "@/lib/types";
import type { CustomerRow } from "@/lib/types-people";
import type { CustomerAccount } from "@/lib/types-money";

/* What the customers pages read that no other area does: each read written once. */

type Query = Parameters<typeof api.get>[1];

/** A page of customers; `counts` for the list's tabs; `newThisYear` for its figure. */
export type CustomerPage = Paged<CustomerRow> & { counts?: { all: number; company: number; individual: number; archived: number }; newThisYear?: number };

/** Customers, a page of them, for a search. */
export const customerRows = (query: Query) => api.get<CustomerPage>("/customers", query);

/** Where a customer's money went: what they paid, what it covered, what was spent on them. */
export const customerAccountOf = (id: string) => api.get<CustomerAccount>(`/customers/${id}/account`);
