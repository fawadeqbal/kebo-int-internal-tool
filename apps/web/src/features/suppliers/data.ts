import "server-only";
import { api } from "@/lib/api";
import { facts } from "@/lib/reads";
import type { Paged } from "@/lib/types";
import type { SupplierOrders } from "@/lib/types-facts";
import type { SupplierRow } from "@/lib/types-people";

/* What the suppliers pages read that no other area does: each read written once. */

type Query = Parameters<typeof api.get>[1];

/** A page of suppliers, with their cities, the offers waiting and the list's tab counts. */
export type SupplierList = Paged<SupplierRow & { city: string | null }> & { cities: string[]; waiting: number; counts?: { all: number; offers: number; none: number; mine: number } };

/** Suppliers, a page of them, for a search. */
export const supplierRows = (query: Query) => api.get<SupplierList>("/suppliers", query);

/** A supplier's orders with us (Insights): what was ordered, paid and is still owed, order by order. */
export const supplierOrdersOf = (id: string) => facts<SupplierOrders>("supplier-orders", { supplierId: id });
