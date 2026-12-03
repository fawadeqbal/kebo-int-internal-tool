"use server";

import { revalidatePath } from "next/cache";
import { api } from "@/lib/api";
import { attempt, formValues, type ActionState, onceOf } from "@/lib/actions";
import { money } from "@/lib/format";
import { refreshOrder } from "@/lib/order-refresh";

/* Recording money in: an order's Payment tab, the money lists and Record payment use these. */

/** What recording a payment answers (the order's payments after it, and the new one's id). */
type PaymentsAnswer = {
  currency: string;
  due: string;
  createdId?: string;
  payments: { id: string; receivedAmount: string; receivedCurrency: string; paidByName: string | null }[];
};

/** The note after money in: how much from whom, what is still to come, and its receipt. */
function paymentNote(orderId: string, r: ActionState): ActionState {
  const d = r.data as PaymentsAnswer | undefined;
  const p = d?.payments.find((x) => x.id === d.createdId);
  if (!d || !p) return r;
  const from = p.paidByName ? ` from ${p.paidByName}` : "";
  return {
    ...r,
    message: "Payment recorded",
    detail: `${money(p.receivedAmount, p.receivedCurrency)}${from} · ${Number(d.due) > 0 ? `${money(d.due, d.currency)} still to come` : "nothing more is due"}`,
    next: [{ label: "Receipt", href: `/print/orders/${orderId}/payment-receipt?ref=${p.id}` }],
  };
}

/** The other orders a transfer pays, sent as JSON (empty when missing or unreadable). */
const partsOf = (json: string | undefined): unknown[] => {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** What the Record payment form says, as the API takes it (the same for recording it and for sending it to verify). */
function paymentBody(form: FormData, currency: string) {
  const v = formValues(form);
  const parts = partsOf(v.parts);
  const received = v.receivedAmount ?? v.amount;
  return {
    kind: v.kind,
    // Money v2: `amount` is this order's part (blank: what it counts as, up to what is due).
    amount: v.receivedAmount !== undefined ? v.amount || null : v.amount,
    receivedAmount: received,
    receivedCurrency: v.receivedCurrency || currency,
    rate: v.receivedCurrency && v.receivedCurrency !== currency ? v.rate || null : null,
    paidByName: v.paidByName?.trim() || null,
    bankCharges: v.bankCharges || "0",
    currency,
    paidOn: v.paidOn,
    method: v.method,
    reference: v.reference?.trim() || null,
    note: v.note?.trim() || null,
    accountId: v.accountId || null,
    parts,
    ...(v.bankStep ? { bankStep: v.bankStep } : {}),
  };
}

export async function paymentAction(orderId: string, currency: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const r = await attempt(form, () => api.post(`/orders/${orderId}/payments`, paymentBody(form, currency), { once: onceOf(form) }), "Payment recorded.");
  if (!r.ok) return r;
  refreshOrder(orderId);
  return paymentNote(orderId, r);
}

/**
 * Someone who does not record money themselves (Staff) adds a payment received: it waits for a manager to
 * verify, and counts on the order only then. The same form and the same checks as recording it.
 */
export async function submitPaymentAction(orderId: string, currency: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const body = paymentBody(form, currency);
  const r = await attempt(form, () => api.post("/submissions", { kind: "payment", orderId, body }, { once: onceOf(form) }), "Sent to a manager to verify.");
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  // Waiting for someone: blue, and what it will count for once verified.
  return { ...r, kind: "wait", detail: `${money(body.receivedAmount, body.receivedCurrency)} · it counts on the order once a manager verifies it` };
}

const refreshCustomer = (customerId: string) => {
  revalidatePath(`/customers/${customerId}`, "layout");
  revalidatePath("/orders", "layout");
  revalidatePath("/finance", "layout");
  revalidatePath("/purchasing", "layout");
  revalidatePath("/payments", "layout");
};

/** One transfer over several of the customer's orders; the rest becomes their credit. */
export async function customerReceiptAction(customerId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const v = formValues(form);
  const parts = partsOf(v.parts);
  const body = {
    receivedAmount: v.receivedAmount,
    receivedCurrency: v.receivedCurrency,
    currency: v.currency,
    rate: v.receivedCurrency !== v.currency ? v.rate || null : null,
    paidOn: v.paidOn,
    method: v.method,
    reference: v.reference?.trim() || null,
    paidByName: v.paidByName?.trim() || null,
    note: v.note?.trim() || null,
    accountId: v.accountId || null,
    parts,
  };
  const r = await attempt(form, () => api.post(`/customers/${customerId}/receipts`, body, { once: onceOf(form) }), "Payment recorded.");
  if (r.ok) refreshCustomer(customerId);
  return r;
}
