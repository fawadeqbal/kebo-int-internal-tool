import "server-only";
import { cache } from "react";
import { api } from "@/lib/api";
import { load } from "@/lib/session";
import type { DealDetail, HistoryEntry } from "@/lib/types";
import type { QuotationView, RevisionDraft, SourcingView } from "@/lib/types-deals";
import type { SupplierRequests } from "@/lib/types-flow";
import type { Funnel } from "@/lib/types-facts";
import { facts } from "@/lib/reads";

/**
 * An inquiry's data, fetched once per request: the inquiry layout (its steps
 * bar) and each step page ask for the same things.
 */
/** One inquiry as its pages show it (read as it is: a page that must have it uses dealOf). */
export const dealDetailOf = (id: string) => api.get<DealDetail>(`/inquiries/${id}`);
export const dealOf = cache((id: string) => load(() => dealDetailOf(id)));
/** The supplier offers, costed (people who see supplier prices; 403 otherwise). */
export const sourcingOf = cache((id: string) => api.get<SourcingView>(`/inquiries/${id}/sourcing`));
export const quotationOf = cache((id: string) => api.get<QuotationView>(`/inquiries/${id}/quotation`));
/** Every change on the inquiry, its offers, quotation, files and order (newest first). */
export const dealHistoryOf = cache((id: string) => api.get<HistoryEntry[]>("/history", { type: "deal", id }));
/** Who was asked for prices on an inquiry, and who answered. */
export const supplierRequestsOf = (id: string) => api.get<SupplierRequests>(`/inquiries/${id}/supplier-requests`);
/** A draft revision's values, as its editor starts from them. */
export const revisionValuesOf = (revisionId: string) => api.get<RevisionDraft>(`/revisions/${revisionId}/values`);
/** The values a quotation's next revision starts from. */
export const nextRevisionDraftOf = (quotationId: string) => api.get<RevisionDraft>(`/quotations/${quotationId}/draft`);
/** The inquiries of a span as a funnel (Insights): how many came, were quoted, won and lost. */
export const funnelOf = (from: string, to: string) => facts<Funnel>("funnel", { from, to });
