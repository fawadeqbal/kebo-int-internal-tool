"use server";

import { revalidatePath } from "next/cache";
import { api, ApiError } from "@/lib/api";
import { attempt, formBody, formValues, reasonOf, type ActionState, onceOf } from "@/lib/actions";
import type { OrderLineView } from "@/lib/types-orders";
import { refreshOrder as refresh } from "@/lib/order-refresh";

/**
 * One stage forward or back. When something looks off the API answers
 * code "confirm" with the warnings; the form shows them and sends again with
 * confirm=true (and an optional note) when the person goes ahead anyway.
 */
export async function moveStageAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const body = {
    to: v.to,
    confirm: v.confirm === "true",
    note: v.note?.trim() || null,
    readyOn: v.readyOn || null,
    shippedOn: v.shippedOn || null,
    blNo: v.blNo?.trim() || null,
    reason: reasonOf(form),
  };
  const r = await attempt(form, () => api.post(`/orders/${orderId}/stage`, body), v.to === "done" ? "Order closed." : "Order moved.");
  if (r.ok) refresh(orderId);
  return r;
}

const DETAIL_FIELDS = ["shipBy", "readyOn", "shippedOn", "blNo", "containerNo", "documentTitle", "portOfDischarge", "customerRef", "customerPoOn", "consignee", "notifyParty", "deliveryAddress"] as const;

/**
 * The Details card: ship-by, ready date, the contract destination and the heading; shipped on, the B/L and
 * the container too when the order has no shipping module (they are saved on Shipment 1). Only the fields
 * the form has are sent: a field it does not show is never cleared.
 */
export async function detailsAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const body: Record<string, string | null> = {};
  for (const k of DETAIL_FIELDS) if (k in v) body[k] = v[k]?.trim() || null;
  const r = await attempt(form, () => api.patch(`/orders/${orderId}/details`, { ...body, reason: reasonOf(form) }), "Details saved.");
  if (r.ok) refresh(orderId);
  return r;
}

/**
 * How the papers print (Documents): the heading over the items, and — when the route differs from the one
 * accepted — whether the agreed payment conditions print too. Only what the form has is sent.
 */
export async function papersPrintAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const r = await attempt(
    form,
    async () => {
      if ("documentTitle" in v) await api.patch(`/orders/${orderId}/details`, { documentTitle: v.documentTitle?.trim() || null, reason: reasonOf(form) });
      if ("printConditions" in v && v.printConditions) await api.post(`/orders/${orderId}/quoted-terms`, { print: v.printConditions === "yes" });
      return null;
    },
    "Saved.",
  );
  if (r.ok) refresh(orderId);
  return { ...r, data: undefined };
}

const SUPPLIER_TERMS_FIELDS = ["basis", "basisPlace", "leadDays", "leadFrom", "warrantyMonths", "warrantyFrom", "warranty", "paymentNote", "moq", "notes"] as const;

/**
 * What was agreed with a supplier (design "terms that travel", step 3b): Delivery, the payment's note, Warranty and
 * Conditions on its purchase order; once it is sent, a change from its offer asks why (the form asks, then sends again).
 */
export async function supplierTermsAction(orderId: string, poId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const body: Record<string, string | null> = {};
  for (const k of SUPPLIER_TERMS_FIELDS) if (k in v) body[k] = v[k]?.trim() || null;
  const r = await attempt(form, () => api.patch(`/orders/${orderId}/purchase-orders/${poId}/terms`, { ...body, reason: reasonOf(form) }), "What was agreed with the supplier is saved.");
  if (r.ok) refresh(orderId);
  return { ...r, data: undefined };
}

const AGREED_FIELDS = ["incotermPlace", "portOfDischarge", "leadDays", "leadFrom", "shipBy", "warrantyMonths", "warrantyFrom", "warranty", "deliveryConditions", "paymentConditions", "notes"] as const;

/**
 * What was agreed with the customer (design "terms that travel"): Delivery, Warranty and Conditions; a change
 * from the quotation asks why (the form asks, then sends again).
 */
export async function agreedAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const body: Record<string, string | null> = {};
  for (const k of AGREED_FIELDS) if (k in v) body[k] = v[k]?.trim() || null;
  const r = await attempt(form, () => api.patch(`/orders/${orderId}/agreed`, { ...body, reason: reasonOf(form) }), "What was agreed is saved.");
  if (r.ok) refresh(orderId);
  return r;
}

/** The packing case by case: payload { lines: [{ lineId, cases: [{ caseNo, count, packageType, lengthMm, widthMm, heightMm, netWeightKg, grossWeightKg, cbm }] }] }. */
export async function casesAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const r = await attempt(form, () => api.put(`/orders/${orderId}/cases`, formBody(form)), "Packing list saved.");
  if (r.ok) refresh(orderId);
  return r;
}

/** The packing list's shipping marks (the order's details; nothing else changes: the container is the shipment's, edited on Shipping). */
export async function packingMarksAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const r = await attempt(form, () => api.patch(`/orders/${orderId}/details`, { shippingMarks: v.shippingMarks?.trim() || null }), "Saved.");
  if (r.ok) refresh(orderId);
  return r;
}

/** What one line's change answered: the line, or why not. */
export type OrderLineResult = { ok: true; line: OrderLineView } | { ok: false; message: string };

/**
 * One line, changed in a step's line table: { set: "received" | "packing" |
 * "delivered", …the fields changed }. Answers in the line table's terms.
 */
export async function orderLineAction(orderId: string, lineId: string, body: Record<string, unknown>): Promise<OrderLineResult> {
  try {
    const r = await api.patch<{ line: OrderLineView }>(`/order-lines/${lineId}`, body);
    refresh(orderId);
    return { ok: true, line: r.line };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 401) return { ok: false, message: "Your session ended. Please sign in again." };
      const field = Object.values(e.body.fieldErrors ?? {}).find((v) => v?.length)?.[0];
      return { ok: false, message: field ?? e.message };
    }
    console.error("[order lines]", e);
    return { ok: false, message: "Something went wrong. Please try again." };
  }
}

/**
 * Money in from the customer (managers): what arrived (any currency, the rate),
 * this order's part, other orders it also pays, the rest as the customer's
 * credit; "Money reached us" ticks the bank step with it.
 */
export async function cancelOrderAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const body = {
    reason: v.reason,
    ...(v.customerMoney ? { customerMoney: v.customerMoney } : {}),
    ...(v.supplierMoney ? { supplierMoney: v.supplierMoney } : {}),
    refundNow: v.refundNow === "true",
    refundAccountId: v.refundAccountId || null,
    refundOn: v.refundOn || null,
  };
  const r = await attempt(form, () => api.post(`/orders/${orderId}/cancel`, body), "Order cancelled.");
  if (r.ok) refresh(orderId);
  return r;
}

/** Gives the proforma its number (KEB260916TN07), dated today. */
export async function issueProformaAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const r = await attempt(form, () => api.post<{ proforma: { number: string } }>(`/orders/${orderId}/proforma`), undefined);
  if (r.ok) {
    refresh(orderId);
    return { ...r, message: `Proforma issued as ${(r.data as { proforma: { number: string } }).proforma.number}.` };
  }
  return r;
}

/** Pays (part of) the order from the customer's credit (managers). */
export async function useCreditAction(orderId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const r = await attempt(form, () => api.post(`/orders/${orderId}/use-credit`, { amount: v.amount, on: v.on || null }, { once: onceOf(form) }), "Paid from the customer's credit.");
  if (r.ok) refresh(orderId);
  return r;
}

/** Who handles the order (the panel's picker): the person on its inquiry, saved there; both pages show it now. */
export async function assignOrderAction(orderId: string, inquiryId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const r = await attempt(form, () => api.post(`/inquiries/${inquiryId}/assign`, { assigneeId: v.assigneeId || null, reason: reasonOf(form) }), "Assignment saved.");
  if (!r.ok) return r;
  revalidatePath(`/orders/${orderId}`, "layout");
  revalidatePath(`/inquiries/${inquiryId}`, "layout");
  const d = r.data as { assignee?: { name?: string } | null } | undefined;
  return { ...r, message: d?.assignee?.name ? `${d.assignee.name} handles this order` : "Nobody handles this order now" };
}
