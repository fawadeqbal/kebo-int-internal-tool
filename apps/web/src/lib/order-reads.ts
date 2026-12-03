import "server-only";
import { cache } from "react";
import { api } from "@/lib/api";
import { load } from "@/lib/session";
import type { OrderMoney } from "@/lib/types-money";
import type { OrderView, PaymentsView } from "@/lib/types-orders";

/* An order's own endpoints, each read alone (not the order page's whole read): its Payment and Documents tabs, the
   money lists, Record payment and a payment's page use them. */

export const orderPaymentsOf = cache((id: string) => api.get<PaymentsView>(`/orders/${id}/payments`));
export const orderAloneOf = cache((id: string) => load(() => api.get<OrderView>(`/orders/${id}`)));
export const orderMoneyAloneOf = cache((id: string) => api.get<OrderMoney>(`/orders/${id}/money`));
