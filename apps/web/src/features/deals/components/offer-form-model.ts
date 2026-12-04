import { type ReactNode } from "react";
import { CircleCheck, Factory, History, ShieldCheck, Tag, Truck } from "lucide-react";
import {
  leadWords,
  offerPartsFrom,
  parseLead,
  parseWarranty,
  REASON_CHOICES,
  WARRANTY_FROM_LABEL,
  type Incoterm,
  type LeadFrom,
  type WarrantyFrom,
} from "@kebo/shared";
import type { ActionState } from "@/lib/actions";
import type { SupplierOption, SupplierQuoteView } from "@/lib/types-deals";
import { date } from "@/lib/format";
import {
  partRows,
  partsPayload,
  wholeOrNull,
  type PartRow,
  type PartsPreset,
} from "@/components/deals/terms-fields";

export type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** What changing the offer's % does to its lines: those at the old % follow, the others keep theirs. */
export function taxRateNote(lines: { taxRate: number }[], oldRate: number, newRate: string): ReactNode {
  const next = Number(newRate || 0);
  if (!lines.length || !Number.isFinite(next) || next === oldRate) return null;
  const follow = lines.filter((l) => Number(l.taxRate) === oldRate).length;
  const own = lines.length - follow;
  if (!follow) return `No item is at ${oldRate}%, so no item changes: each keeps its own %.`;
  return `${follow === lines.length ? `All ${follow}` : follow} item${follow === 1 ? "" : "s"} at ${oldRate}% change to ${next}%${own ? `; ${own} with ${own === 1 ? "its" : "their"} own % stay${own === 1 ? "s" : ""} as ${own === 1 ? "it is" : "they are"}` : ""}.`;
}

/** The basis in the list, with what it means in two or three words. */
export const BASIS_WORDS: Record<Incoterm, string> = {
  EXW: "at their factory",
  FCA: "to our carrier",
  FAS: "beside the ship at the port",
  FOB: "on board at the port",
  CFR: "freight paid",
  CIF: "freight and insurance paid",
  CPT: "carriage paid",
  CIP: "carriage and insurance paid",
  DAP: "delivered",
  DPU: "delivered and unloaded",
  DDP: "delivered, duties paid",
};

export interface QuoteState {
  supplier: { id: string | null; name: string } | null;
  reference: string;
  currency: string;
  /** When the currency changes on an offer with prices: turn them into the new currency, or keep the numbers. */
  convertPrices: boolean;
  receivedOn: string;
  validUntil: string;
  basis: Incoterm | "";
  basisPlace: string;
  /** The lead time's words: an older offer's, kept until days are typed (with days they are worked out). */
  leadTime: string;
  /** The lead time as days from a moment. */
  leadDays: string;
  leadFrom: LeadFrom;
  moq: string;
  /** A note on how they are paid (by T/T to their account…). */
  paymentTerms: string;
  /** What they ask, as parts (like their plan on an order); its "when we order" parts are the advance. */
  parts: PartRow[];
  /** The warranty's words: what it covers (an older offer: its whole warranty). */
  warranty: string;
  warrantyMonths: string;
  warrantyFrom: WarrantyFrom;
  notes: string;
  /** Their prices have the tax in them (null: a new offer, the company's default). */
  taxIncluded: boolean | null;
  /** The offer's tax % as typed ("": a new offer, the company's default). */
  taxRate: string;
}

/**
 * How the form opens. An older offer kept its lead time and warranty as words: where they say the days or
 * months plainly the form starts from them (and says so), else the words stay as they are.
 */
export function initialState(quote: SupplierQuoteView | null, today: string, usualAdvance: number): QuoteState {
  const lead =
    quote?.leadDays !== null && quote?.leadDays !== undefined
      ? { days: quote.leadDays, from: quote.leadFrom ?? "after_payment" }
      : parseLead(quote?.leadTime);
  const warranty =
    quote?.warrantyMonths !== null && quote?.warrantyMonths !== undefined
      ? { months: quote.warrantyMonths, from: quote.warrantyFrom ?? "shipment", rest: quote.warranty }
      : parseWarranty(quote?.warranty);
  return {
    supplier: quote ? { id: quote.supplier.id, name: quote.supplier.name } : null,
    reference: quote?.reference ?? "",
    currency: quote?.currency ?? "CNY",
    convertPrices: true,
    receivedOn: quote?.receivedOn ?? today,
    validUntil: quote?.validUntil ?? "",
    basis: quote?.basis ?? "",
    basisPlace: quote?.basisPlace ?? "",
    leadTime: lead ? "" : (quote?.leadTime ?? ""),
    leadDays: lead ? String(lead.days) : "",
    leadFrom: lead?.from ?? "after_payment",
    moq: quote?.moq ?? "",
    paymentTerms: quote?.paymentTerms ?? "",
    parts: partRows(quote ? quote.paymentParts : offerPartsFrom(usualAdvance)),
    warranty: warranty ? (warranty.rest ?? "") : (quote?.warranty ?? ""),
    warrantyMonths: warranty ? String(warranty.months) : "",
    warrantyFrom: warranty?.from ?? "shipment",
    notes: quote?.notes ?? "",
    taxIncluded: quote ? quote.taxIncluded : null,
    taxRate: quote ? String(quote.taxRate) : "",
  };
}

/** The offer's details; its lines are added and changed in the line table, one at a time. */
export function payload(s: QuoteState, convertible?: boolean) {
  const days = wholeOrNull(s.leadDays);
  return {
    supplierId: s.supplier?.id ?? null,
    newSupplierName: s.supplier && !s.supplier.id ? s.supplier.name : null,
    reference: s.reference,
    receivedOn: s.receivedOn,
    validUntil: s.validUntil || null,
    currency: s.currency.trim().toUpperCase(),
    convertPrices: s.convertPrices && !!convertible,
    basis: s.basis || null,
    basisPlace: s.basisPlace,
    // With days the words are worked out from them; without, an older offer's words are kept.
    leadDays: days,
    leadFrom: s.leadFrom,
    leadTime: days === null ? s.leadTime : null,
    moq: s.moq,
    paymentTerms: s.paymentTerms,
    paymentParts: partsPayload(s.parts, "supplier"),
    warranty: s.warranty,
    warrantyMonths: wholeOrNull(s.warrantyMonths),
    warrantyFrom: s.warrantyFrom,
    notes: s.notes,
    // Not set (a new offer): the company's default.
    ...(s.taxIncluded === null ? {} : { taxIncluded: s.taxIncluded }),
    ...(s.taxRate.trim() === "" ? {} : { taxRate: s.taxRate.trim() }),
  };
}

/** The usual payments to start from (the same as a supplier's plan on an order). */
export const OFFER_PRESETS: PartsPreset[] = [
  {
    label: "30% when we order · 70% when ready",
    parts: [
      { name: "Deposit", share: 30, rule: "on_order" },
      { name: "Balance", share: 70, rule: "on_ready" },
    ],
  },
  {
    label: "50 / 50",
    parts: [
      { name: "Deposit", share: 50, rule: "on_order" },
      { name: "Balance", share: 50, rule: "on_ready" },
    ],
  },
  { label: "All when ready", parts: [{ name: "Payment", share: 100, rule: "on_ready" }] },
  { label: "All after shipping", parts: [{ name: "Payment after shipping", share: 100, rule: "after_shipping", days: 30 }] },
];

/** A supplier asked for this inquiry (offered first in the picker): how it stands ("asked 15 Nov · no offer yet"). */
export type AskedSupplier = SupplierOption & { note?: string };

/**
 * The offer's steps (design 18 Nov, the inquiry's rules): Supplier (who sent it, when, and their paper) · Prices (the
 * currency and tax above the lines) · Delivery & payment · Warranty & conditions, then Review (a new offer) or Changes (an edit).
 */
export type OfferStep = "supplier" | "prices" | "terms" | "conditions" | "review" | "changes";

/** The offer's parts: the steps that hold its fields, and its page's boxes. */
export type OfferPart = Exclude<OfferStep, "review" | "changes">;

export const OFFER_PART_LABEL: Record<OfferPart, string> = { supplier: "Supplier", prices: "Prices", terms: "Delivery & payment", conditions: "Warranty & conditions" };

export const STEP_ICON: Record<OfferStep, typeof Factory> = {
  supplier: Factory,
  prices: Tag,
  terms: Truck,
  conditions: ShieldCheck,
  review: CircleCheck,
  changes: History,
};

/** One change in an edit: which field, its words, old → new, and the part it is in. */
export type OfferChange = { key: string; label: string; from: string; to: string; part: OfferPart };

/** What changed between how the window opened and now, in words, part by part. */
export function offerChanges(a: QuoteState, b: QuoteState): OfferChange[] {
  const short = (t: string) => (t.trim() ? (t.trim().length > 40 ? `${t.trim().slice(0, 40)}…` : t.trim()) : "");
  const day = (d: string) => (d ? date(d) : "");
  const tax = (x: QuoteState) => {
    const r = Number(x.taxRate || 0);
    return r > 0 ? `${r}% ${x.taxIncluded ? "included" : "added"}` : "no tax";
  };
  const lead = (x: QuoteState) => (x.leadDays.trim() ? leadWords(Number(x.leadDays) || 0, x.leadFrom, "supplier") : x.leadTime.trim() );
  const plan = (x: QuoteState) => (x.parts.length ? x.parts.map((p) => `${p.share}%`).join(" / ") : "");
  const warranty = (x: QuoteState) => (x.warrantyMonths.trim() ? `${x.warrantyMonths.trim()} months from ${WARRANTY_FROM_LABEL[x.warrantyFrom]}` : "");
  const all: (OfferChange & { same: boolean })[] = [
    { key: "supplier", label: "Supplier", from: a.supplier?.name ?? "", to: b.supplier?.name ?? "", part: "supplier", same: (a.supplier?.id ?? a.supplier?.name) === (b.supplier?.id ?? b.supplier?.name) },
    { key: "receivedOn", label: "Received on", from: day(a.receivedOn), to: day(b.receivedOn), part: "supplier", same: a.receivedOn === b.receivedOn },
    { key: "validUntil", label: "Valid until", from: day(a.validUntil), to: day(b.validUntil), part: "supplier", same: a.validUntil === b.validUntil },
    { key: "reference", label: "Their reference", from: short(a.reference), to: short(b.reference), part: "supplier", same: a.reference.trim() === b.reference.trim() },
    { key: "currency", label: "Currency", from: a.currency.toUpperCase(), to: b.currency.toUpperCase(), part: "prices", same: a.currency.trim().toUpperCase() === b.currency.trim().toUpperCase() },
    { key: "tax", label: "Tax", from: tax(a), to: tax(b), part: "prices", same: tax(a) === tax(b) },
    { key: "basis", label: "Incoterm", from: a.basis , to: b.basis , part: "terms", same: a.basis === b.basis },
    { key: "basisPlace", label: b.basis === "EXW" ? "Town" : "Port", from: short(a.basisPlace), to: short(b.basisPlace), part: "terms", same: a.basisPlace.trim() === b.basisPlace.trim() },
    { key: "lead", label: "Lead time", from: lead(a), to: lead(b), part: "terms", same: lead(a) === lead(b) },
    { key: "parts", label: "Payment", from: plan(a), to: plan(b), part: "terms", same: JSON.stringify(partsPayload(a.parts, "supplier")) === JSON.stringify(partsPayload(b.parts, "supplier")) },
    { key: "paymentTerms", label: "Payment note", from: short(a.paymentTerms), to: short(b.paymentTerms), part: "terms", same: a.paymentTerms.trim() === b.paymentTerms.trim() },
    { key: "warrantyMonths", label: "Warranty", from: warranty(a), to: warranty(b), part: "conditions", same: warranty(a) === warranty(b) },
    { key: "warranty", label: "What it covers", from: short(a.warranty), to: short(b.warranty), part: "conditions", same: a.warranty.trim() === b.warranty.trim() },
    { key: "moq", label: "Minimum order", from: short(a.moq), to: short(b.moq), part: "conditions", same: a.moq.trim() === b.moq.trim() },
    { key: "notes", label: "Notes", from: short(a.notes), to: short(b.notes), part: "conditions", same: a.notes.trim() === b.notes.trim() },
  ];
  return all.filter((c) => !c.same).map(({ same: _, ...c }) => c);
}

/** The quick reasons for changing an offer (design rules 18 Nov: Why? is asked only when something changed). */
export const OFFER_REASONS = [...REASON_CHOICES.supplierPrice.slice(0, 2), "Typed wrong", "Mistake fixed"];

/** A row of the Changes table: Part · What · Was · Now · Undo on fixed columns; on a phone, What and Undo. */
export const CHANGE_ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-line px-4 py-2 sm:grid-cols-[8.5rem_minmax(0,1fr)_minmax(0,9rem)_minmax(0,9rem)_4rem]";

/** What the window saved, for its owner: the reason given and what changed (each box keeps its own history). */
export type OfferSaved = { reason?: string; changes: OfferChange[] };

export const OFFER_STEPS: { key: OfferStep; label: string }[] = [
  { key: "supplier", label: "Supplier" },
  { key: "prices", label: "Prices" },
  { key: "terms", label: "Delivery & payment" },
  { key: "conditions", label: "Warranty & conditions" },
  { key: "review", label: "Review" },
  { key: "changes", label: "Changes" },
];

/** Where each field the API can refuse is typed. */
export const FIELD_STEP: Record<string, OfferStep> = {
  supplierId: "supplier",
  newSupplierName: "supplier",
  reference: "supplier",
  receivedOn: "supplier",
  validUntil: "supplier",
  currency: "prices",
  convertPrices: "prices",
  taxRate: "prices",
  taxIncluded: "prices",
  basis: "terms",
  basisPlace: "terms",
  leadDays: "terms",
  leadFrom: "terms",
  leadTime: "terms",
  paymentParts: "terms",
  paymentTerms: "terms",
  advancePercent: "terms",
  warranty: "conditions",
  warrantyMonths: "conditions",
  warrantyFrom: "conditions",
  moq: "conditions",
  notes: "conditions",
};

/** What the API said about the lines of a new offer ("lines.2.unitPrice") as "Line 3: Enter the supplier's price". */
export function lineErrors(errors: ActionState["errors"]): string[] {
  const out: string[] = [];
  for (const [key, list] of Object.entries(errors ?? {})) {
    if (!list?.length || (key !== "lines" && !key.startsWith("lines."))) continue;
    const n = Number(key.split(".")[1]);
    const say = Number.isInteger(n) ? `Item ${n + 1}: ${list[0]}` : list[0]!;
    if (!out.includes(say)) out.push(say);
  }
  return out;
}
