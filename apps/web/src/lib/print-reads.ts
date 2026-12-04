import "server-only";
import { api } from "./api";
import type { OrderDocument, RevisionDoc } from "./types-orders";
import type { PaperDocView } from "./types-papers";
import type { ReportView } from "./types-deals";
import type { PaymentPaper } from "@kebo/shared";

/* What the print pages read (a paper, a document, a payment's paper, a report, a quotation), and the translator's
 * memory their Chinese comes from: each written once. The print pages have no area folder of their own. */

type Query = Parameters<typeof api.get>[1];

/** An order's paper as it prints (draft or final; its options from the address). */
export const paperDocOf = (orderId: string, kind: string, query?: Query) => api.get<PaperDocView>(`/orders/${orderId}/papers/${kind}/doc`, query);
/** An order's document (proforma, packing list) as it prints (`v`: a final version; `shipment`: one shipment's packing list). */
export const orderDocumentOf = (orderId: string, kind: string, query?: { v: string } | { shipment: string }) =>
  api.get<OrderDocument>(`/orders/${orderId}/documents/${kind}`, query);
/** A payment's paper (a receipt, a voucher). */
export const paymentPaperOf = (kind: string, id: string) => api.get<PaymentPaper>(`/treasury/payments/${kind}/${id}/paper`);
/** The report of a span, as it prints. */
export const reportView = (query: Query) => api.get<ReportView>("/reports", query);
/** A quotation's revision as it prints. */
export const revisionDocOf = (id: string) => api.get<RevisionDoc>(`/revisions/${id}`);
/** What the translator's memory has for these texts now, and how many it is still writing. */
export const lookupTranslations = (texts: string[]) => api.post<{ found: Record<string, string>; waiting: number }>("/translations/lookup", { texts });
