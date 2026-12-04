import {
  convertMinor,
  costSummary,
  documentTotals,
  fromMinor,
  fxRate,
  landedUnitCosts,
  priceForMargin,
  toMinor,
} from "@kebo/money";
import {
  balanceTermsOfParts,
  basisGap,
  depositOfParts,
  parseLead,
  parseWarranty,
  quotePartsFrom,
  type BasisStep,
  type Incoterm,
  type LeadFrom,
  type PaymentRoute,
  type WarrantyFrom,
} from "@kebo/shared";
import type { ActionState } from "@/lib/actions";
import type { OfferLine, QuoteOffers, RevisionDraft } from "@/lib/types-deals";
import { numberText, rowKey } from "./form-bits";
import {
  partRows,
  partsPayload,
  rowsAsParts,
  wholeOrNull,
  type PartRow,
  type PartsPreset,
} from "@/components/deals/terms-fields";

export type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** The steps of a quotation's window (design "one way, any number"). */
export type QuoteStep = "lines" | "delivery" | "payment" | "warranty";

export const QUOTE_STEPS: { key: QuoteStep; label: string }[] = [
  { key: "lines", label: "Prices" },
  { key: "delivery", label: "Delivery" },
  { key: "payment", label: "Payment" },
  { key: "warranty", label: "Warranty & conditions" },
];

/** The form's sections, and the step each is on (the offers to quote are not a step). */
export type Section = "options" | "quotation" | "delivery" | "payment" | "warranty" | "conditions";

export const SECTION_STEP: Record<Section, QuoteStep | null> = { options: null, quotation: "lines", delivery: "delivery", payment: "payment", warranty: "warranty", conditions: "warranty" };

export const ROUTE_SHORT: Record<PaymentRoute, string> = { informal: "informal", bank_contract: "bank", letter_of_credit: "LC" };

export interface ChargeState {
  key: string;
  /** Charges have no parts (the line table's rows always say so). */
  parentKey: null;
  type: "service" | "charge";
  description: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  unitCost: string;
}

export interface OptionState {
  key: string;
  /** null: the customer's items, priced by hand. */
  supplierQuoteId: string | null;
  /** The lead time's words: an older option's, kept until days are typed (with days they are worked out). */
  leadTime: string;
  /** The lead time we promise as days from a moment. */
  leadDays: string;
  leadFrom: LeadFrom;
  discount: string;
  /** Our price per line, by supplier line id (or customer item id). */
  prices: Record<string, string>;
  charges: ChargeState[];
  /** Costs between the supplier's basis and ours, by step (to the port, sea freight…). */
  costs: Partial<Record<BasisStep, CostState>>;
}

export interface CostState {
  amount: string;
  currency: string;
  note: string;
}

export interface EditorState {
  currency: string;
  incoterm: Incoterm;
  incotermPlace: string;
  /** Where the goods go, printed as the port of discharge. */
  portOfDischarge: string;
  /** How the customer pays ("": not decided yet). */
  paymentRoute: PaymentRoute | "";
  /** The payment as parts: the plan the order starts with (the deposit and balance are worked out from them). */
  parts: PartRow[];
  validUntil: string;
  /** Payment conditions, printed under the parts. */
  paymentTerms: string;
  /** Delivery conditions, printed under the delivery time. */
  deliveryTerms: string;
  /** The warranty's words: what it covers (an older quotation: its whole warranty). */
  warranty: string;
  warrantyMonths: string;
  warrantyFrom: WarrantyFrom;
  notes: string;
  options: OptionState[];
}

export const str = (v: number | string | null | undefined) => (v === null || v === undefined ? "" : String(v));

export const money2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "");

export const valid = (v: string) => v.trim() !== "" && Number.isFinite(Number(numberText(v)));

/**
 * The editor's values from the API's, as they are (the price editor saves them back unchanged): the payment's
 * parts (an older client's draft: its deposit and balance as parts), the lead times and the warranty as kept.
 */
export function fromDraft(d: RevisionDraft): EditorState {
  return {
    currency: d.currency,
    incoterm: d.incoterm,
    incotermPlace: str(d.incotermPlace),
    portOfDischarge: str(d.portOfDischarge),
    paymentRoute: d.paymentRoute ?? "",
    parts: partRows(d.paymentParts?.length ? d.paymentParts : quotePartsFrom(Number(d.depositPercent), d.balanceTerms)),
    validUntil: d.validUntil,
    paymentTerms: str(d.paymentTerms),
    deliveryTerms: str(d.deliveryTerms),
    warranty: str(d.warranty),
    warrantyMonths: str(d.warrantyMonths),
    warrantyFrom: d.warrantyFrom ?? "shipment",
    notes: str(d.notes),
    options: d.options.map((o, i) => ({
      key: `option-${i}`,
      supplierQuoteId: o.supplierQuoteId,
      leadTime: str(o.leadTime),
      leadDays: str(o.leadDays),
      leadFrom: o.leadFrom ?? "after_payment",
      discount: Number(o.discount) ? Number(o.discount).toFixed(2) : "",
      prices: Object.fromEntries(o.prices.map((p) => [p.lineId, money2(Number(p.unitPrice))])),
      charges: o.charges.map((c, k) => ({
        key: `charge-${i}-${k}`,
        parentKey: null,
        type: c.type,
        description: c.description,
        quantity: str(c.quantity),
        unit: c.unit,
        unitPrice: money2(Number(c.unitPrice)),
        unitCost: c.unitCost === null ? "" : money2(Number(c.unitCost)),
      })),
      costs: Object.fromEntries(
        (o.costs ?? []).map((c) => [c.step, { amount: money2(Number(c.amount)), currency: c.currency, note: c.note ?? "" }]),
      ),
    })),
  };
}

/** What the option's supplier offer pays for vs the basis we sell on (null: no supplier offer, or its basis is not said). */
export function gapOf(o: OptionState, offers: QuoteOffers, selling: Incoterm) {
  if (!o.supplierQuoteId) return null;
  return basisGap(offers.offers.find((x) => x.supplierQuoteId === o.supplierQuoteId)?.basis ?? null, selling);
}

/** The words a step gets when it is shown to the customer as its own line. */
export const STEP_LINE: Record<BasisStep, (place: string) => string> = {
  to_port: () => "Transport to the port",
  freight: (place) => `Sea freight${place ? ` to ${place}` : ""}`,
  insurance: () => "Cargo insurance",
  delivery: (place) => `Delivery${place ? ` to ${place}` : ""}`,
  duties: () => "Import duties and taxes",
};

export const asLineOf = (o: OptionState, step: BasisStep) => o.charges.some((c) => c.description.startsWith(STEP_LINE[step]("")));

/** The costs to reach our basis in the quotation's currency; which are still empty; a currency without a rate. */
export function extraOf(o: OptionState, offers: QuoteOffers, selling: Incoterm, currency: string) {
  const gap = gapOf(o, offers, selling);
  const out = { minor: 0, empty: [] as BasisStep[], noRate: null as string | null, needed: gap?.needed ?? [] };
  for (const step of out.needed) {
    const c = o.costs[step];
    const amount = c && valid(c.amount) ? Number(numberText(c.amount)) : 0;
    if (!(amount > 0)) {
      if (!asLineOf(o, step)) out.empty.push(step);
      continue;
    }
    const rate = /^[A-Z]{3}$/.test(currency) ? fxRate(c!.currency, currency, offers.mainCurrency, offers.rates) : null;
    if (rate === null) out.noRate = c!.currency;
    else out.minor += convertMinor(toMinor(numberText(c!.amount)), rate);
  }
  return out;
}

/** The lines an option offers: the supplier's (locked), or the customer's items when there are no supplier prices. */
export function linesOf(o: OptionState, offers: QuoteOffers): OfferLine[] | null {
  if (!o.supplierQuoteId) return offers.items.map((i) => ({ ...i, requestedItemId: i.id, answersNo: i.no, unitCost: null }));
  return offers.offers.find((x) => x.supplierQuoteId === o.supplierQuoteId)?.lines ?? null;
}

export function payload(s: EditorState, offers: QuoteOffers) {
  const costsOf = (o: OptionState) =>
    (gapOf(o, offers, s.incoterm)?.needed ?? [])
      .filter((step) => valid(o.costs[step]?.amount ?? "") && Number(numberText(o.costs[step]!.amount)) > 0)
      .map((step) => ({
        step,
        amount: numberText(o.costs[step]!.amount),
        currency: o.costs[step]!.currency.trim().toUpperCase(),
        note: o.costs[step]!.note,
      }));
  const parts = rowsAsParts(s.parts);
  return {
    currency: s.currency.trim().toUpperCase(),
    incoterm: s.incoterm,
    incotermPlace: s.incotermPlace,
    portOfDischarge: s.portOfDischarge,
    // Worked out from the parts by the API too; sent for what still reads them.
    depositPercent: depositOfParts(parts),
    balanceTerms: balanceTermsOfParts(parts),
    paymentRoute: s.paymentRoute || null,
    paymentParts: partsPayload(s.parts, "customer"),
    validUntil: s.validUntil,
    paymentTerms: s.paymentTerms,
    deliveryTerms: s.deliveryTerms,
    warranty: s.warranty,
    warrantyMonths: wholeOrNull(s.warrantyMonths),
    warrantyFrom: s.warrantyFrom,
    notes: s.notes,
    options: s.options.map((o) => ({
      supplierQuoteId: o.supplierQuoteId,
      // With days the words are worked out from them; without, an older option's words are kept.
      leadDays: wholeOrNull(o.leadDays),
      leadFrom: o.leadFrom,
      leadTime: o.leadDays.trim() ? null : o.leadTime,
      discount: numberText(o.discount),
      prices: (linesOf(o, offers) ?? [])
        .filter((l) => valid(o.prices[l.id] ?? ""))
        .map((l) => ({ lineId: l.id, unitPrice: numberText(o.prices[l.id]!) })),
      charges: o.charges.map((c) => ({
        type: c.type,
        description: c.description,
        quantity: numberText(c.quantity),
        unit: c.unit.trim() || "lot",
        unitPrice: numberText(c.unitPrice),
        unitCost: numberText(c.unitCost) || null,
      })),
      costs: costsOf(o),
    })),
  };
}

/**
 * Prices for every line that has a cost, at a margin, on the landed cost: the
 * line's cost plus its share of the costs to reach our basis (freight…), so the
 * prices cover them. Lines without a cost keep what they have.
 */
export function priced(lines: OfferLine[], prices: Record<string, string>, margin: number, extraMinor = 0) {
  const next = { ...prices };
  const landed = landedUnitCosts(
    lines.map((l) => ({ unitCostMinor: l.unitCost === null ? null : toMinor(l.unitCost), quantity: numberText(l.quantity) || 0 })),
    extraMinor,
  );
  lines.forEach((l, i) => {
    if (landed[i] !== null) next[l.id] = fromMinor(priceForMargin(landed[i]!, margin));
  });
  return next;
}

/** An option's lines, totals and costing (what it costs us to reach our terms, and the margin that leaves). */
export function optionTotals(o: OptionState, offers: QuoteOffers, incoterm: Incoterm, currency: string) {
  const lines = linesOf(o, offers) ?? [];
  const rows = [
    ...lines.map((l) => ({ quantity: numberText(l.quantity) || 0, unitPrice: numberText(o.prices[l.id] ?? "") || 0, cost: l.unitCost })),
    ...o.charges.map((c) => ({
      quantity: numberText(c.quantity) || 0,
      unitPrice: numberText(c.unitPrice) || 0,
      cost: valid(c.unitCost) ? numberText(c.unitCost) : null,
    })),
  ];
  const totals = documentTotals(rows, numberText(o.discount) || 0);
  const extra = extraOf(o, offers, incoterm, currency);
  const costing = costSummary(
    rows.map((r) => ({
      quantity: r.quantity,
      unitPriceMinor: toMinor(r.unitPrice),
      unitCostMinor: r.cost === null || r.cost === undefined ? null : toMinor(r.cost),
    })),
    totals.discount,
    extra.minor,
  );
  return { lines, totals, costing, extra };
}

export const currencyOf = (s: EditorState) => (/^[A-Za-z]{3}$/.test(s.currency.trim()) ? s.currency.trim().toUpperCase() : "—");

/**
 * What the margin box starts with: the margin the quotation's options have now, when they share one (to one
 * decimal), so the box says what is there. Options at different margins, or none with a cost: the usual
 * margin from Settings, which only prices what is added.
 */
export function startMargin(s: EditorState, offers: QuoteOffers): string {
  const margins = s.options
    .map((o) => optionTotals(o, offers, s.incoterm, currencyOf(s)).costing.marginPercent)
    .filter((m): m is number => m !== null)
    .map((m) => Math.round(m * 10) / 10);
  const one = margins.length > 0 && margins.every((m) => m === margins[0]) ? margins[0]! : null;
  return String(one !== null && one >= 0 && one < 100 ? one : offers.defaultMargin);
}

/**
 * Every option priced at one margin on its landed cost (its lines' costs plus the costs to reach our terms).
 * A line without a cost, and an option priced by hand (the customer's items), keep their prices.
 */
export function pricedAll(s: EditorState, offers: QuoteOffers, margin: number): OptionState[] {
  const currency = currencyOf(s);
  return s.options.map((o) => ({
    ...o,
    prices: priced(linesOf(o, offers) ?? [], o.prices, margin, extraOf(o, offers, s.incoterm, currency).minor),
  }));
}

/** A margin typed in the box: a number from 0 up to (not) 100. */
export function marginOf(text: string): number | null {
  const n = Number(numberText(text));
  return text.trim() !== "" && Number.isFinite(n) && n >= 0 && n < 100 ? n : null;
}

/** The usual payments to start from (as on the order's plan). */
export const CUSTOMER_PRESETS: PartsPreset[] = [
  {
    label: "30% now · 70% before shipment",
    parts: [
      { name: "Deposit", share: 30, rule: "on_order" },
      { name: "Balance", share: 70, rule: "before_shipment" },
    ],
  },
  {
    label: "50 / 50",
    parts: [
      { name: "Deposit", share: 50, rule: "on_order" },
      { name: "Balance", share: 50, rule: "before_shipment" },
    ],
  },
  {
    label: "30 · 60 · 10 after the site test",
    parts: [
      { name: "Deposit", share: 30, rule: "on_order" },
      { name: "Before shipment", share: 60, rule: "before_shipment" },
      { name: "After the site test", share: 10, rule: "after_sat", days: 0 },
    ],
  },
  { label: "All against the B/L copy", parts: [{ name: "Payment against the B/L copy", share: 100, rule: "against_bl_copy" }] },
];

/** With a letter of credit: the usual LC payment too. */
export const LC_PRESET: PartsPreset = {
  label: "30% now · 70% by LC at sight",
  parts: [
    { name: "Deposit", share: 30, rule: "on_order" },
    { name: "Balance by LC", share: 70, rule: "lc", days: 0 },
  ],
};

/**
 * A draft opened in the form: an older option's lead time words, and an older warranty's, read for their days
 * and months where they say them plainly (the form says so, and nothing is saved until Save).
 */
export function withFacts(s: EditorState): { state: EditorState; leadWords: Record<string, string>; warrantyWords: string | null } {
  const leadWordsOf: Record<string, string> = {};
  const options = s.options.map((o) => {
    if (o.leadDays.trim() || !o.leadTime.trim()) return o;
    const lead = parseLead(o.leadTime);
    if (!lead) return o;
    leadWordsOf[o.key] = o.leadTime;
    return { ...o, leadDays: String(lead.days), leadFrom: lead.from, leadTime: "" };
  });
  const w = !s.warrantyMonths.trim() ? parseWarranty(s.warranty) : null;
  return {
    state: { ...s, options, ...(w ? { warrantyMonths: String(w.months), warrantyFrom: w.from, warranty: w.rest ?? "" } : {}) },
    leadWords: leadWordsOf,
    warrantyWords: w ? s.warranty : null,
  };
}

/** A new option for an offer (or the customer's items): its prices, and the supplier's lead time promised from the same moment. */
export function newOption(offer: QuoteOffers["offers"][number] | null, prices: Record<string, string>): OptionState {
  const days = offer?.leadDays ?? null;
  return {
    key: rowKey(),
    supplierQuoteId: offer?.supplierQuoteId ?? null,
    leadTime: days === null ? (offer?.leadTime ?? "") : "",
    leadDays: days === null ? "" : String(days),
    leadFrom: offer?.leadFrom ?? "after_payment",
    discount: "",
    prices,
    charges: [],
    costs: {},
  };
}
