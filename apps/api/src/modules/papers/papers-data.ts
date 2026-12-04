import { type PaperKind } from "@kebo/shared";
import { type PaperCtx, type Built, hsOf } from "./paper-common";
import { salesContract, commercialInvoice, purchaseOrder, shippingAdvice } from "./papers-trade";
import { report, deliveryNote, satCertificate } from "./papers-site";
import { paymentReceipt, paymentRequest, billOfExchange, beneficiaryCertificate, coverLetter, customerStatement } from "./papers-money";
// What papers.service.ts takes from here; the builders themselves live in paper-common, papers-trade, papers-site and papers-money.
export { receiptMark, livePlanOfPaper } from "./papers-money";
export { fatOf } from "./papers-site";
export { suppliersOf } from "./papers-trade";
export { paperOrderInclude, type PaperOrder, type StatementData, type PaperCtx, positionOf, agreedOf } from "./paper-common";

export const BUILDERS: Record<PaperKind, (c: PaperCtx) => Built> = {
  "sales-contract": salesContract,
  "payment-request": paymentRequest,
  "payment-receipt": paymentReceipt,
  "customer-statement": customerStatement,
  "purchase-order": purchaseOrder,
  "fat-report": (c) => report(c),
  "commercial-invoice": commercialInvoice,
  "shipping-advice": shippingAdvice,
  "bill-of-exchange": billOfExchange,
  "beneficiary-certificate": beneficiaryCertificate,
  "bank-cover-letter": coverLetter,
  "delivery-note": deliveryNote,
  "sat-certificate": satCertificate,
};

/** The lines still without an HS code (the Make page asks for each). */
export const hsMissing = (c: PaperCtx) => hsOf(c).missing;
