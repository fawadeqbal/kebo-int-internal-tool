import { z } from "zod";
import {
  ATTACHMENT_KINDS,
  BALANCE_TERMS,
  PARTY_TYPES,
  EXPENSE_BEARERS,
  EXPENSE_CATEGORIES,
  INCOTERMS,
  BASIS_STEPS,
  INQUIRY_CHANNELS,
  INQUIRY_STAGES,
  LINE_CONDITIONS,
  LINE_TYPES,
  LOST_REASONS,
  MONEY_ACCOUNT_KINDS,
  ORDER_STAGES,
  PAYMENT_KINDS,
  PAYMENT_METHODS,
  PAYMENT_ROUTES,
  PRIORITIES,
  REVISION_STATUSES,
  SENT_VIA,
} from "../enums";
import { amount, bool, currency, email, id, isoDate, keptEnum, keptInt, keptText, listQuery, amountOr, optionalAmount, optionalDate, optionalId, optionalRate, optionalText, optionalPercent, partShare, percentOr, phone, quantity, text } from "./common";
import { DEFAULT_TAX_RATE } from "../workflows/tax";
import { HS_CODE, HS_CODE_HINT } from "../workflows/hs";
import { LEAD_FROMS, OFFER_PART_RULES, PART_RULE_DAYS, partsAddUp, QUOTE_PART_RULES, WARRANTY_FROMS, type TermsSide } from "../workflows/terms";
import { PLAN_DUE_RULES } from "../workflows/money-route";
import { CANCEL_CUSTOMER_MONEY, CANCEL_SUPPLIER_MONEY, SUPPLIER_DUE_RULES } from "../workflows/money-route";
import { FLOW_STEPS } from "../workflows/flow";
import { STORED } from "../stored-values";

/** A yes/no that may be left out (left out on a change: kept as it was). */
const optionalBool = z.preprocess(
  (v) => (v === undefined || v === null || v === "" ? undefined : v === true || v === "true" || v === "on" || v === "1"),
  z.boolean().optional(),
);

/**
 * Why a change was made. Optional in the schema: the API asks for it (409
 * "reason_needed") only where a change affects others (see workflows/reasons).
 */
export const reasonField = optionalText(500).optional();

/* ---------------------------------------------------------------- customers */

export const contactInput = z
  .object({
    id: optionalId,
    name: text(120, "Enter the contact's name"),
    email,
    phone,
    whatsapp: phone,
    wechat: optionalText(80),
    position: optionalText(80),
    isPrimary: bool.default(false),
  })
  .refine((c) => c.email || c.phone || c.whatsapp || c.wechat, { message: "Give at least one way to reach this contact", path: ["phone"] });

export const customerInput = z.object({
  type: z.enum(PARTY_TYPES).default("company"),
  name: text(200, "Enter the company or person's name"),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "Choose a country"),
  address: optionalText(500),
  taxNo: optionalText(60),
  regNo: optionalText(60),
  defaultCurrency: currency.default("USD"),
  /** Letters on documents (proforma numbers), e.g. "TN". Empty: from the name. */
  initials: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{1,6}$/, "Use 1 to 6 letters, e.g. TN")
      .nullable()
      .default(null),
  ),
  notes: optionalText(5000),
  contacts: z.array(contactInput).min(1, "Add at least one contact").max(20),
  reason: reasonField,
  /** Save even though a contact's email or phone matches another customer. */
  allowDuplicate: bool.default(false),
});
export type CustomerInput = z.infer<typeof customerInput>;

export const supplierInput = z.object({
  name: text(200, "Enter the supplier's name"),
  contactPerson: optionalText(120),
  phone,
  wechat: optionalText(80),
  email,
  address: optionalText(500),
  bankDetails: optionalText(1000),
  notes: optionalText(5000),
  /** The person in our team who looks after this supplier. */
  ownerId: optionalId,
  reason: reasonField,
});
export type SupplierInput = z.infer<typeof supplierInput>;

/** Customers or suppliers from an uploaded Excel file (the page has read and checked the rows). */
export const customerImport = z.object({
  customers: z.array(customerInput).min(1, "No customers to add").max(500, "Up to 500 customers at once"),
  fileName: optionalText(200),
});
export type CustomerImport = z.infer<typeof customerImport>;

export const supplierImport = z.preprocess(
  // "factories": the web of the day before (step C of the rename), during a deploy.
  (v) => (v && typeof v === "object" && !Array.isArray(v) && "factories" in v && !("suppliers" in v) ? { ...v, suppliers: (v as { factories: unknown }).factories } : v),
  z.object({
    suppliers: z.array(supplierInput).min(1, "No suppliers to add").max(500, "Up to 500 suppliers at once"),
    fileName: optionalText(200),
  }),
);
export type SupplierImport = z.infer<typeof supplierImport>;

/** What an import did: how many were added, and which were left out and why. */
export interface ImportResult {
  added: number;
  skipped: { name: string; reason: string }[];
}

/* ---------------------------------------------------------------- inquiries */

export const requestedItemInput = z.object({
  id: optionalId,
  /** A part of another item: that item's id (saved items), or its position in `items` (0-based, for new ones). */
  parentId: optionalId,
  partOf: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().int().min(0).nullable()).default(null),
  description: text(2000, "Each item needs a description"),
  model: optionalText(120),
  quantity,
  unit: z.string().trim().max(20).default("pcs"),
  targetPrice: optionalAmount,
});

export const inquiryInput = z
  .object({
  customerId: id("Choose a customer"),
  contactId: optionalId,
  channel: z.enum(INQUIRY_CHANNELS).default("email"),
  category: text(120, "Choose a category"),
  title: optionalText(200),
  requirements: optionalText(20000),
  priority: z.enum(PRIORITIES).default("normal"),
  requiredBy: optionalDate,
  assigneeId: optionalId,
  /** Optional: often the customer sends only a requirement or a URS; the lines are made at supplier prices. */
  items: z.array(requestedItemInput).max(1000).default([]),
  reason: reasonField,
})
  .refine((v) => v.items.length > 0 || !!v.requirements, {
    message: "Write what the customer needs, or add their list of items",
    path: ["requirements"],
  });
export type InquiryInput = z.infer<typeof inquiryInput>;

export const stageMoveInput = z
  .object({
    to: z.enum(INQUIRY_STAGES),
    lostReason: z.preprocess(STORED.lostReason.input, z.enum(LOST_REASONS).nullish()),
    note: optionalText(2000),
    reason: reasonField,
  })
  .refine((v) => v.to !== "lost" || !!v.lostReason, { message: "Choose why the inquiry was lost", path: ["lostReason"] });
export type StageMoveInput = z.infer<typeof stageMoveInput>;

export const holdInput = z.object({ onHold: bool, note: optionalText(2000), reason: reasonField });
export const assignInput = z.object({ assigneeId: optionalId, reason: reasonField });

/** Split an item into parts (at supplier pricing): each part is an item of its own, numbered under it (3.1, 3.2). */
export const splitItemInput = z.object({
  parts: z
    .array(z.object({ description: text(2000, "Each part needs a description"), model: optionalText(120), quantity, unit: z.string().trim().max(20).default("pcs") }))
    .min(1, "Add at least one part")
    .max(50),
  reason: reasonField,
});
export type SplitItemInput = z.infer<typeof splitItemInput>;

/** A file's type and note (URS & Documents). */
export const attachmentInput = z.object({
  kind: z.preprocess(STORED.attachmentKind.input, z.enum(ATTACHMENT_KINDS).default("other")),
  note: optionalText(300),
  /** Evidence for a supplier offer (only people who see supplier prices see it). */
  supplierQuoteId: optionalId,
});
export type AttachmentInput = z.infer<typeof attachmentInput>;

export const inquiryListQuery = listQuery.extend({
  stage: z.union([z.enum(INQUIRY_STAGES), z.enum(["open", "overdue", "on_hold", "all"])]).optional(),
  assignee: z.union([z.literal("me"), z.literal("unassigned"), z.uuid()]).optional(),
  customerId: z.uuid().optional(),
  priority: z.enum(PRIORITIES).optional(),
  channel: z.enum(INQUIRY_CHANNELS).optional(),
  category: z.string().trim().max(120).optional(),
  /** "no": leave out the ones on hold (the Board's stage columns; On hold is a column of its own). */
  held: z.enum(["no"]).optional(),
  /** Only these (comma-separated): Select's Export to Excel. */
  ids: z.preprocess((v) => (typeof v === "string" ? v.split(",").filter(Boolean) : v), z.array(z.uuid()).max(200)).optional(),
  sort: z.enum(["newest", "oldest", "required", "priority", "updated"]).default("newest"),
});
export type InquiryListQuery = z.infer<typeof inquiryListQuery>;

/* ---------------------------------------------------------------- terms (design "terms that travel") */

/** A part's days: only for the rules that take them (their usual days when left empty), else none. */
const partDays =
  (side: TermsSide) =>
  <P extends { rule: string; days?: number | null }>(p: P): Omit<P, "days"> & { days: number | null } => {
    const usual = PART_RULE_DAYS[side][p.rule];
    return { ...p, days: usual === undefined ? null : (p.days ?? usual) };
  };

/** One part of a customer's payment (a quotation's): its name, its share of the total, and when it falls due. */
export const quotePartInput = z
  .object({
    label: text(80, "Give each part a name"),
    percent: partShare,
    rule: z.enum(QUOTE_PART_RULES, "Choose when it is paid"),
    days: keptInt(0, 3650),
  })
  .transform(partDays("customer"));
/** One part of what a supplier asks (its offer's): its name, its share, and when we pay it. */
export const offerPartInput = z
  .object({
    label: text(80, "Give each part a name"),
    percent: partShare,
    rule: z.enum(OFFER_PART_RULES, "Choose when it is paid"),
    days: keptInt(0, 3650),
  })
  .transform(partDays("supplier"));
export const quotePartsInput = z.array(quotePartInput).min(1, "Add a part").max(8, "Use at most 8 parts").refine(partsAddUp, "The parts must add up to 100%");
export const offerPartsInput = z.array(offerPartInput).min(1, "Add a part").max(8, "Use at most 8 parts").refine(partsAddUp, "The parts must add up to 100%");

/* ---------------------------------------------------------------- sourcing */

export const supplierQuoteLineInput = z.object({
  id: optionalId,
  /** Which of the customer's items this answers (empty for extras the supplier added). */
  requestedItemId: optionalId,
  /** A part of an earlier line of this offer: that line's position in `lines` (0-based). */
  partOf: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().int().min(0).nullable()).default(null),
  /** Another spec of an earlier line of this offer (its position in `lines`): a choice beside it, left out of the total. */
  specOf: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().int().min(0).nullable()).default(null),
  description: text(2000, "Each item needs a description"),
  model: optionalText(120),
  quantity,
  unit: z.string().trim().max(20).default("pcs"),
  unitPrice: amount("Enter the supplier's price"),
  /** This item's tax %; left out: the offer's tax %. Added on top of the price, or included in it, as the offer says. */
  taxRate: optionalPercent,
});

export const supplierQuoteInput = z
  .object({
    /** An existing supplier, or a new one by name. */
    supplierId: optionalId,
    newSupplierName: optionalText(200),
    reference: optionalText(80),
    receivedOn: isoDate(),
    validUntil: optionalDate,
    currency: currency.default("CNY"),
    /**
     * The supplier's prices have the tax in them (true) or the tax is added on top (false), and the
     * offer's tax %, applied to its lines (a line can have its own). Left out: a new offer takes the
     * company's default (Settings), an edited one keeps what it has.
     */
    taxIncluded: bool.optional(),
    taxRate: optionalPercent,
    /** The supplier's price basis (EXW, FOB…) and its place ("Zhangjiagang", "Qingdao"). */
    basis: z.preprocess((v) => (v === "" ? null : v), z.enum(INCOTERMS).nullable().default(null)),
    basisPlace: optionalText(60),
    /** The lead time's words; with leadDays they are worked out from them ("30 days after the advance"). */
    leadTime: optionalText(120),
    /** The lead time as days from a moment (design "terms that travel"). Left out: kept as it is. */
    leadDays: keptInt(0, 3650, "Enter the days"),
    leadFrom: keptEnum(LEAD_FROMS, "Choose what the days count from"),
    moq: optionalText(60),
    paymentTerms: optionalText(2000),
    /** The warranty's words: what it covers (with warrantyMonths), or the whole warranty. Left out: kept as it is. */
    warranty: keptText(300),
    /** The warranty as months from a moment (shipment, delivery, the site test). Left out: kept as it is. */
    warrantyMonths: keptInt(0, 240, "Enter the months"),
    warrantyFrom: keptEnum(WARRANTY_FROMS, "Choose what the months count from"),
    /**
     * The advance the supplier asks when we order, in % (seeds its payment plan on the order and is printed on
     * the purchase order; the payment terms text stays as a note). Empty: the company's default (Settings).
     * With paymentParts it is worked out from them.
     */
    advancePercent: optionalPercent,
    /**
     * What the supplier asks, as parts (like its plan on an order): their "when we order" parts are the advance.
     * Left out: the advance % as it is (and the rest when ready).
     */
    paymentParts: offerPartsInput.nullish(),
    notes: optionalText(5000),
    /** Left out: the lines are not touched (they are added one by one, see supplierLinesInput). */
    lines: z.array(supplierQuoteLineInput).max(1000).optional(),
    /**
     * When the currency changes: true turns every line's price into the new
     * currency at the Settings rates (CNY 7,100 → USD 1,000); false keeps the
     * numbers (they were typed in the new currency already).
     */
    convertPrices: bool.default(false),
    reason: reasonField,
  })
  .refine((v) => v.supplierId || v.newSupplierName, { message: "Choose a supplier or type a new one", path: ["supplierId"] });
export type SupplierQuoteInput = z.infer<typeof supplierQuoteInput>;

/**
 * Lines added to an offer as they are typed or pasted: after a line (or at the
 * end), at the same level as that line or as parts of `parentId`.
 */
export const supplierLinesInput = z.object({
  lines: z.array(supplierQuoteLineInput.omit({ id: true })).min(1, "Add an item").max(1000),
  /** Insert after this line (and its parts); empty = at the end. */
  afterId: optionalId,
  /** All new lines become parts of this line (pasting under a line). */
  parentId: optionalId,
  reason: reasonField,
});
export type SupplierLinesInput = z.infer<typeof supplierLinesInput>;

/** One line changed in place (only the fields sent). */
export const supplierLinePatch = z.object({
  requestedItemId: optionalId.optional(),
  description: text(2000, "Each item needs a description").optional(),
  model: optionalText(120).optional(),
  quantity: quantity.optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  unitPrice: amount("Enter the supplier's price").optional(),
  taxRate: percentOr(DEFAULT_TAX_RATE).optional(),
  /** Another spec of this line of the same offer (empty: a line of its own, counted in the total). */
  alternativeOfId: optionalId.optional(),
  reason: reasonField,
});
export type SupplierLinePatch = z.infer<typeof supplierLinePatch>;

/** Up / down among its neighbours, into the line above as a part, or out to a line of its own. */
export const lineMoveInput = z.object({ to: z.enum(["up", "down", "indent", "outdent"]), reason: reasonField });
export type LineMoveInput = z.infer<typeof lineMoveInput>;

/** Start an offer from another supplier's lines (same products, this supplier's models and prices). */
export const copyLinesInput = z.object({ fromQuoteId: id("Choose the offer to copy"), withPrices: bool.default(false) });
export type CopyLinesInput = z.infer<typeof copyLinesInput>;


/* ---------------------------------------------------------------- quotations */

/** Our selling price for one line of an option: a supplier line, or (without supplier prices) one of the customer's items. */
export const optionPriceInput = z.object({ lineId: id("Unknown item"), unitPrice: amount("Enter a price") });

/** An extra the supplier does not supply: sea freight, inspection, insurance… (our own price and, if known, cost). */
export const chargeInput = z.object({
  type: z.enum(LINE_TYPES).exclude(["goods"]).default("charge"),
  description: text(2000, "Each charge needs a description"),
  quantity,
  unit: z.string().trim().max(20).default("lot"),
  unitPrice: amount("Enter a price"),
  unitCost: optionalAmount,
});

/**
 * One option (A, B…): one supplier's offer — its lines exactly as the supplier
 * gave them, locked — with our prices, discount and lead time, plus charges.
 * Without supplier prices (supplierQuoteId empty) the lines are the customer's items.
 */
/**
 * A cost between the supplier's price basis and ours (EXW → FOB: to the port;
 * FOB → CFR: sea freight…), in any currency; it is part of the option's cost
 * and spread into its prices.
 */
export const basisCostInput = z.object({
  step: z.enum(BASIS_STEPS),
  amount: amountOr(0),
  currency: currency.default("USD"),
  note: optionalText(200),
});
export type BasisCostInput = z.infer<typeof basisCostInput>;

export const optionInput = z.object({
  supplierQuoteId: optionalId,
  prices: z.array(optionPriceInput).max(1000),
  charges: z.array(chargeInput).max(20).default([]),
  costs: z.array(basisCostInput).max(BASIS_STEPS.length).default([]),
  discount: amountOr(0),
  /** The lead time's words; with leadDays they are worked out from them ("45 days after the deposit"). */
  leadTime: optionalText(120),
  /** The lead time we promise as days from a moment (design "terms that travel"). */
  leadDays: keptInt(0, 3650, "Enter the days"),
  leadFrom: keptEnum(LEAD_FROMS, "Choose what the days count from"),
});
export type OptionInput = z.infer<typeof optionInput>;

export const revisionInput = z.object({
  currency: currency.default("USD"),
  incoterm: z.enum(INCOTERMS).default("FOB"),
  incotermPlace: optionalText(80),
  /** Where the goods go, printed as the port of discharge. Left out: kept as it is. */
  portOfDischarge: keptText(80),
  /** With paymentParts: worked out from them (their "on the order" parts; the balance's rule). */
  depositPercent: percentOr(30),
  balanceTerms: z.enum(BALANCE_TERMS).default("before_shipment"),
  /** How the customer pays; empty: not decided yet (chosen on the order). Left out: kept as it is. */
  paymentRoute: keptEnum(PAYMENT_ROUTES, "Choose how they pay"),
  /** The payment as parts, the plan the order starts with. Left out: the deposit % and the balance terms. */
  paymentParts: quotePartsInput.nullish(),
  validUntil: isoDate(),
  /** Printed under the payment (deposit and balance), e.g. "By T/T; L/C at sight accepted". */
  paymentTerms: optionalText(5000),
  /** Printed under the delivery, e.g. "Packing: export wooden cases. Inspection before shipment." */
  deliveryTerms: optionalText(5000),
  /** The warranty's words: what it covers (with warrantyMonths), or the whole warranty. Left out: kept as it is. */
  warranty: keptText(300),
  /** The warranty as months from a moment (shipment, delivery, the site test). Left out: kept as it is. */
  warrantyMonths: keptInt(0, 240, "Enter the months"),
  warrantyFrom: keptEnum(WARRANTY_FROMS, "Choose what the months count from"),
  notes: optionalText(5000),
  /** Options A, B… in this order; the customer accepts exactly one. */
  options: z.array(optionInput).min(1, "Add at least one option").max(6, "Use at most 6 options"),
  reason: reasonField,
});
export type RevisionInput = z.infer<typeof revisionInput>;

export const revisionMoveInput = z.object({
  // "Not chosen" is not an answer anyone records: it follows when the customer accepts another quotation.
  to: z.enum(REVISION_STATUSES).exclude(["draft", "superseded", "void", "not_chosen"]),
  /** Accepted: the option the customer chose (needed when there is more than one). */
  optionId: optionalId,
  /** The day it was sent or answered; today when empty. */
  on: optionalDate,
  /** Sent: how it went to the customer. */
  via: z.preprocess((v) => (v === "" ? undefined : v), z.enum(SENT_VIA).optional()),
  /** Accepted: the customer's PO number or reference, kept on the order. */
  customerRef: optionalText(80),
  /** Accepted: how the customer pays; empty: what the quotation's terms imply. */
  route: z.preprocess((v) => (v === "" ? undefined : v), z.enum(PAYMENT_ROUTES).optional()),
  reason: reasonField,
});

/**
 * New quotations (any number per inquiry, A, B, C…): one draft for each supplier offer ticked, or null for one
 * priced by hand from the customer's items ("Own prices"); an offer can be quoted again on other terms. Each
 * starts in this currency, valid until this day, its lines priced at this margin (on the price).
 */
export const newQuotationsInput = z.object({
  offers: z
    .array(z.string().trim().uuid("Choose an offer").nullable())
    .min(1, "Tick at least one offer")
    .max(10, "Make at most 10 at once")
    .refine((ids) => new Set(ids).size === ids.length, "Each offer once"),
  currency: currency,
  validUntil: isoDate(),
  margin: z.coerce.number({ error: "Enter the margin" }).min(0, "The margin cannot be below 0%").lt(100, "The margin must be under 100%"),
});
export type NewQuotationsInput = z.infer<typeof newQuotationsInput>;

/** A list typed in one box ("a@x.com, b@y.com"), as the multipart form sends it. */
const listOf = (s: string | undefined) => (s ?? "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);

/**
 * Several quotations of one inquiry in one email (multipart: these fields, and their PDFs as files `pdfs` in the
 * same order as `revisionIds`); each draft is then marked sent by email.
 */
export const quotationsEmailForm = z.object({
  revisionIds: z.string().transform(listOf).pipe(z.array(z.string().uuid("Choose the quotations")).min(1, "Choose the quotations").max(10, "Send at most 10 at once")),
  to: z.string().transform(listOf).pipe(z.array(z.string().email("Check the email address")).min(1, "Who is it to?").max(10)),
  cc: z.string().optional().transform(listOf).pipe(z.array(z.string().email("Check the copy address")).max(10)),
  subject: text(300, "Write a subject"),
  message: optionalText(10000),
});
export type QuotationsEmailForm = z.infer<typeof quotationsEmailForm>;

/** Several quotations marked sent at once (sent another way: WhatsApp, in person…). */
export const quotationsSentInput = z.object({
  revisionIds: z.array(z.string().uuid("Choose the quotations")).min(1, "Choose the quotations").max(10, "At most 10 at once"),
  on: optionalDate,
  via: z.preprocess((v) => (v === "" ? undefined : v), z.enum(SENT_VIA).optional()),
});

/** Email a revision: to whom, a copy, the subject and message, and its PDF (base64, made by the web app). */
export const revisionEmailInput = z.object({
  to: z.array(z.string().trim().email("Check the email address")).min(1, "Who is it to?").max(10),
  cc: z.array(z.string().trim().email("Check the copy address")).max(10).default([]),
  subject: text(300, "Write a subject"),
  message: optionalText(10000),
  pdf: z.string().max(20_000_000).nullish(),
  fileName: optionalText(200),
});

/* ---------------------------------------------------------------- orders */

/**
 * What was agreed with the customer, changed on the order after the quotation was accepted (design "terms that
 * travel"): Delivery (the place, the port of discharge, the lead time, ship by), Warranty and Conditions. The
 * payment is changed in its plan. Left out: kept as it is. Changed from what the quotation said: Why? is asked.
 */
/**
 * Changing what was agreed with a supplier (design "terms that travel", step 3b): Delivery (the basis and its place,
 * the lead time), the payment's note (the parts are its plan's), Warranty and Conditions (minimum order, notes).
 * Left out: kept as it is. Changed from what its offer said: Why? is asked.
 */
export const supplierTermsInput = z.object({
  basis: z.preprocess((v) => (v === "" ? null : v), z.enum(INCOTERMS).nullish()),
  basisPlace: keptText(60),
  leadDays: keptInt(0, 3650, "Enter the days"),
  leadFrom: keptEnum(LEAD_FROMS, "Choose what the days count from"),
  warrantyMonths: keptInt(0, 240, "Enter the months"),
  warrantyFrom: keptEnum(WARRANTY_FROMS, "Choose what the months count from"),
  warranty: keptText(300),
  paymentNote: keptText(2000),
  moq: keptText(60),
  notes: keptText(5000),
  reason: reasonField,
});
export type SupplierTermsInput = z.infer<typeof supplierTermsInput>;

export const agreedTermsInput = z.object({
  incotermPlace: keptText(80),
  portOfDischarge: keptText(120),
  leadDays: keptInt(0, 3650, "Enter the days"),
  leadFrom: keptEnum(LEAD_FROMS, "Choose what the days count from"),
  /** A date typed: kept as typed (the lead time no longer moves it); empty: worked out from the lead time again. */
  shipBy: z.preprocess((v) => (v === "" ? null : v), optionalDate.optional()),
  warrantyMonths: keptInt(0, 240, "Enter the months"),
  warrantyFrom: keptEnum(WARRANTY_FROMS, "Choose what the months count from"),
  warranty: keptText(300),
  deliveryConditions: keptText(5000),
  paymentConditions: keptText(5000),
  notes: keptText(5000),
  reason: reasonField,
});
export type AgreedTermsInput = z.infer<typeof agreedTermsInput>;

/** Move an order one stage forward or back. When the move has warnings, send it again with confirm: true. */
export const moveStageInput = z.object({
  to: z.enum(ORDER_STAGES),
  /** Going ahead although there is a warning (no deposit, money still due). */
  confirm: bool.default(false),
  note: optionalText(2000),
  /** In production: when the supplier expects the goods ready. */
  readyOn: optionalDate,
  /** Shipped: the ship date (today when empty) and the B/L number. */
  shippedOn: optionalDate,
  blNo: optionalText(60),
  reason: reasonField,
});
export type MoveStageInput = z.infer<typeof moveStageInput>;

/**
 * The order's dates and details, editable at any time. Only the fields sent change (empty clears one).
 * Shipped on, the B/L and the container are the shipment's (Shipment 1, made when there is none yet):
 * typed here for orders without the shipping module, otherwise edited on Shipping.
 */
export const orderDetailsInput = z.object({
  shipBy: optionalDate.optional(),
  /** One date for every supplier of the order (each supplier's own: readyBy). */
  readyOn: optionalDate.optional(),
  /** Each supplier's ready date (one per supplier; the order's is the latest of them). Only the suppliers sent change. */
  readyBy: z
    .array(z.object({ supplierId: optionalId, readyOn: optionalDate }))
    .max(50)
    .optional(),
  shippedOn: optionalDate.optional(),
  blNo: optionalText(60).optional(),
  /** Heading over the lines on the proforma / invoice / packing list. */
  documentTitle: optionalText(200).optional(),
  portOfDischarge: optionalText(120).optional(),
  /** The packing list's container and the marks on the cartons. */
  containerNo: optionalText(120).optional(),
  shippingMarks: optionalText(2000).optional(),
  /** The customer's own PO: its number and day. */
  customerRef: optionalText(80).optional(),
  customerPoOn: optionalDate.optional(),
  /** Who the goods are consigned to, who is told on arrival, where they are delivered. */
  consignee: optionalText(500).optional(),
  notifyParty: optionalText(500).optional(),
  deliveryAddress: optionalText(500).optional(),
  reason: reasonField,
});
export type OrderDetailsInput = z.infer<typeof orderDetailsInput>;

/** How many of each goods line came in from the supplier (the total so far, not an addition). */
export const receiptInput = z.object({
  on: optionalDate,
  lines: z
    .array(
      z.object({
        lineId: id("Each item must come from the order"),
        receivedQty: z.preprocess((v) => (v === "" || v === null ? 0 : v), z.coerce.number().min(0, "Cannot be negative").max(10_000_000).refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6, "Use at most 2 decimals")),
      }),
    )
    .min(1)
    .max(300),
});
export type ReceiptInput = z.infer<typeof receiptInput>;

const measure = (max: number) => z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.coerce.number().min(0, "Cannot be negative").max(max).nullable());

/** The packing list: per goods line the packages, weights and volume; for the order the shipping marks (the container is the shipment's: sent, it is saved there). */
export const packingInput = z.object({
  containerNo: optionalText(120).optional(),
  shippingMarks: optionalText(2000),
  lines: z
    .array(
      z.object({
        lineId: id("Each item must come from the order"),
        packages: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.coerce.number().int("Whole packages only").min(0).max(1_000_000).nullable()),
        packageType: z.string().trim().max(40).default("Carton").transform((v) => v || "Carton"),
        netWeightKg: measure(10_000_000),
        grossWeightKg: measure(10_000_000),
        cbm: measure(100_000),
      }),
    )
    .min(1)
    .max(300),
});
export type PackingInput = z.infer<typeof packingInput>;

const blankTo = <T>(empty: T) => (v: unknown) => (v === "" || v === null || v === undefined ? empty : v);
const mm = z.preprocess(blankTo(null), z.coerce.number().int("Whole millimetres").min(1, "At least 1 mm").max(100_000).nullable());

/**
 * One row of an item's packing, as the packing list prints it: the package number as marked, how many identical
 * packages, how they are packed, each one's size (mm) and the row's weights (the volume is worked out from the
 * size, else typed), what is in it and which shipment takes it.
 */
export const lineCaseInput = z
  .object({
    caseNo: optionalText(20),
    count: z.preprocess(blankTo(1), z.coerce.number().int("Whole packages only").min(1, "At least 1").max(1_000_000)),
    packageType: z.string().trim().max(80).default("Carton").transform((v) => v || "Carton"),
    lengthMm: mm,
    widthMm: mm,
    heightMm: mm,
    netWeightKg: measure(10_000_000),
    grossWeightKg: measure(10_000_000),
    cbm: measure(100_000),
    /** What is in it ("Main body"), when an item takes more than one package. */
    contents: optionalText(120),
    /** The shipment that takes it (one of the order's); empty: not given to one yet. */
    shipmentId: optionalId,
    /** Inside another package of the order (a mixed pallet): that package's number as marked. */
    inPackage: optionalText(20),
  })
  .refine((c) => c.netWeightKg === null || c.grossWeightKg === null || c.netWeightKg <= c.grossWeightKg, {
    path: ["grossWeightKg"],
    message: "The gross weight is less than the net",
  })
  // Inside another package: no package, number, size or weight of its own (they are that package's).
  .transform((c) =>
    c.inPackage
      ? { ...c, caseNo: null, count: 0, lengthMm: null, widthMm: null, heightMm: null, netWeightKg: null, grossWeightKg: null, cbm: null }
      : c,
  );
export type LineCaseInput = z.infer<typeof lineCaseInput>;

/** The packing case by case: for each item sent, its rows (none: not packed yet); the other items stay as they are. */
export const lineCasesInput = z.object({
  lines: z
    .array(z.object({ lineId: id("Each item must come from the order"), cases: z.array(lineCaseInput).max(500) }))
    .min(1)
    .max(300),
});
export type LineCasesInput = z.infer<typeof lineCasesInput>;

/** An HS code, or empty to clear it. */
const hsCodeText = optionalText(20).refine((v) => v === null || HS_CODE.test(v), HS_CODE_HINT);

const receivedQty = z.preprocess(
  (v) => (v === "" || v === null ? 0 : v),
  z.coerce
    .number()
    .min(0, "Cannot be negative")
    .max(10_000_000)
    .refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6, "Use at most 2 decimals"),
);

/**
 * One line of an order, changed in the step's line table: what came in from the
 * supplier (Production), its packing (Shipping) or what reached the customer
 * (Delivery & SAT). Only the fields sent change; an empty one is cleared.
 */
export const orderLineInput = z.discriminatedUnion("set", [
  z.object({
    set: z.literal("received"),
    receivedQty: receivedQty.optional(),
    receivedOn: optionalDate.optional(),
  }),
  z.object({
    set: z.literal("packing"),
    packages: z
      .preprocess((v) => (v === "" || v === null ? null : v), z.coerce.number().int("Whole packages only").min(0).max(1_000_000).nullable())
      .optional(),
    packageType: optionalText(40).optional(),
    netWeightKg: measure(10_000_000).optional(),
    grossWeightKg: measure(10_000_000).optional(),
    cbm: measure(100_000).optional(),
  }),
  z.object({
    // The papers' customs side (Documents): the customer's and China's HS codes and the item's name in Chinese.
    set: z.literal("customs"),
    hsCode: hsCodeText.optional(),
    hsCodeCn: hsCodeText.optional(),
    descriptionZh: optionalText(4000).optional(),
  }),
  z.object({
    set: z.literal("delivered"),
    deliveredQty: receivedQty.optional(),
    condition: z.preprocess((v) => (v === "" ? null : v), z.enum(LINE_CONDITIONS).nullable()).optional(),
    note: optionalText(200).optional(),
  }),
]);
export type OrderLineInput = z.infer<typeof orderLineInput>;

/**
 * Cancelling an order. With money received: keep it as the customer's credit
 * (the default), refund it (now: account and date; or later, from the credit),
 * or keep it as a cancellation fee. With money paid to the supplier: a refund
 * expected from the supplier, or a loss on the order.
 */
export const cancelOrderInput = z.object({
  reason: text(2000, "Say why the order is cancelled"),
  customerMoney: z.preprocess((v) => (v === "" ? undefined : v), z.enum(CANCEL_CUSTOMER_MONEY).optional()),
  /** Refund now (else it stays as credit until refunded). */
  refundNow: bool.default(false),
  refundAccountId: optionalId,
  refundOn: optionalDate,
  supplierMoney: z.preprocess((v) => (v === "" ? undefined : v), z.enum(CANCEL_SUPPLIER_MONEY).optional()),
});
export type CancelOrderInput = z.infer<typeof cancelOrderInput>;

/* ---------------------------------------------------------------- payments */

/** Another order of the same customer (same currency) a transfer also pays. */
export const paymentPartInput = z.object({
  orderId: id("Choose the order"),
  amount: amount().refine((v) => (v as number) > 0, "Each part must be more than 0"),
});

/**
 * Money in from the customer. Older clients send `amount` + `currency` (the
 * order's currency). Money v2 sends what really arrived (`receivedAmount`,
 * `receivedCurrency`, the `rate`: units of it per one unit of the order's
 * currency; from Settings when empty) and then `amount` is the part for this
 * order (blank: what it counts as, up to what is still due). What is left over
 * pays `parts` (other orders) and the rest becomes the customer's credit.
 */
export const paymentInput = z.object({
  /**
   * Worked out from what the money pays (the deposit while it is open, else the balance); only "other"
   * (money that is not for the plan's instalments) is taken as sent.
   */
  kind: z.preprocess((v) => (v === "" ? undefined : v), z.enum(PAYMENT_KINDS).optional()),
  amount: optionalAmount.optional().transform((v) => v ?? null),
  bankCharges: amountOr(0),
  currency,
  paidOn: isoDate(),
  method: z.enum(PAYMENT_METHODS).default("bank_transfer"),
  reference: optionalText(120),
  note: optionalText(2000),
  /** Which of our accounts it arrived in (the received currency). */
  accountId: optionalId,
  receivedAmount: optionalAmount.optional().transform((v) => v ?? null),
  receivedCurrency: z.preprocess((v) => (v === "" || v === null ? undefined : v), currency.optional()),
  rate: optionalRate.optional().transform((v) => v ?? null),
  /** Someone paying for the customer (their agent). */
  paidByName: optionalText(120).optional().transform((v) => v ?? null),
  parts: z.array(paymentPartInput).max(20).default([]),
  /** "Money reached us": the payment ticks this bank step. */
  bankStep: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["bank_paid_us"]).optional()),
});
export type PaymentInput = z.infer<typeof paymentInput>;

export const voidPaymentInput = z.object({ reason: text(2000, "Say why this payment is being removed") });

/** "Refresh from customer": the buyer on the order's papers taken again from the customer, and why (kept in the history). */
export const buyerRefreshInput = z.object({ reason: text(300, "Say why the buyer is taken again from the customer") });
export type BuyerRefreshInput = z.infer<typeof buyerRefreshInput>;

/** The quotation's own payment text printed on the papers although the route now differs (or not, the default). */
export const quotedTermsInput = z.object({ print: z.boolean() });
export type QuotedTermsInput = z.infer<typeof quotedTermsInput>;

/** Changing a recorded payment says why (asked with code "reason_needed"; kept in the order's history). */
export const editPaymentInput = paymentInput.extend({ reason: optionalText(500).optional() });
export type EditPaymentInput = z.infer<typeof editPaymentInput>;

/**
 * One transfer from the customer recorded on their page: what arrived, the
 * orders' currency and rate, and the parts per order (oldest due first is
 * filled in for you); the rest becomes their credit.
 */
export const customerReceiptInput = z.object({
  receivedAmount: amount().refine((v) => (v as number) > 0, "The amount must be more than 0"),
  receivedCurrency: currency,
  /** The orders' currency (and the credit's). */
  currency,
  rate: optionalRate,
  paidOn: isoDate(),
  method: z.enum(PAYMENT_METHODS).default("bank_transfer"),
  reference: optionalText(120),
  paidByName: optionalText(120),
  note: optionalText(2000),
  accountId: optionalId,
  parts: z.array(paymentPartInput).max(20).default([]),
});
export type CustomerReceiptInput = z.infer<typeof customerReceiptInput>;

/** Paying (part of) an order from the customer's credit. */
export const useCreditInput = z.object({
  amount: amount().refine((v) => (v as number) > 0, "The amount must be more than 0"),
  on: optionalDate,
});
export type UseCreditInput = z.infer<typeof useCreditInput>;

/** Paying the customer's credit back. */
export const creditRefundInput = z.object({
  amount: amount().refine((v) => (v as number) > 0, "The amount must be more than 0"),
  currency,
  on: isoDate(),
  accountId: optionalId,
  note: optionalText(500),
});
export type CreditRefundInput = z.infer<typeof creditRefundInput>;

/** The supplier's payment plan on an order: its parts in order (they add up to what we owe it). */
export const supplierPlanInput = z.object({
  supplierId: id("Choose the supplier"),
  items: z
    .array(
      z.object({
        label: text(80, "Name each part, e.g. Advance"),
        percent: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().min(0).max(100).nullable()),
        amount: amount(),
        dueRule: z.enum(SUPPLIER_DUE_RULES),
        dueOn: optionalDate,
        /** on_ship_plus_days: how many days after the goods leave. */
        dueDays: z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.number().int().min(0).max(3650).optional()),
        /** The supplier's own invoice number for this part, if they sent one. */
        supplierRef: optionalText(60),
      }),
    )
    .min(1, "Add at least one part")
    .max(12),
});
export type SupplierPlanInput = z.infer<typeof supplierPlanInput>;

/** Billing: an invoice is the customer's (receivable) or a supplier's (payable). */
export const INVOICE_SIDES = ["receivable", "payable"] as const;
export type InvoiceSide = (typeof INVOICE_SIDES)[number];
/** GET /billing/invoices: the open ones on one side. ?mine=true: the orders I handle, or the suppliers I look after. */
export const invoicesQuery = z.object({
  side: z.enum(INVOICE_SIDES),
  mine: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});
export type InvoicesQuery = z.infer<typeof invoicesQuery>;

/* ---------------------------------------------------------------- payment plan */

/**
 * The customer's instalments for an order (deposit, balance, or more). They must
 * add up to the order total; a due date is optional ("before shipment" has none
 * until the ship date is known).
 */
export const paymentPlanInput = z.object({
  items: z
    .array(
      z.object({
        id: optionalId,
        label: text(80, "Name each instalment, e.g. Deposit"),
        amount: amount().refine((v) => (v as number) > 0, "Each instalment must be more than 0"),
        /** The date of a fixed row; a date typed without a rule makes the row fixed. */
        dueOn: optionalDate,
        /**
         * When it falls due (fixed | on_ready | on_ship_plus_days | after_papers | after_sat; empty: no date yet).
         * Left out: a row with a date becomes fixed, one without keeps its rule.
         */
        dueRule: z.preprocess((v) => (v === "" ? null : v), z.enum(PLAN_DUE_RULES).nullable().optional()),
        /** on_ship_plus_days / after_papers / after_sat: how many days after. */
        dueDays: z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.number().int().min(0).max(3650).optional()),
      }),
    )
    .min(1, "Add at least one instalment")
    .max(12, "Use at most 12 instalments"),
  reason: optionalText(500).optional(),
});
export type PaymentPlanInput = z.infer<typeof paymentPlanInput>;

/* ---------------------------------------------------------------- supplier payments */

/**
 * Money we sent a supplier for an order, in the currency we paid in. `rate` is
 * how many of that currency make one unit of the order's currency (CNY 7.10
 * per USD), so profit can be worked out; it starts from Settings.
 */
export const supplierPaymentInput = z.object({
  supplierId: id("Choose the supplier"),
  kind: z.enum(PAYMENT_KINDS).default("deposit"),
  amount: amount().refine((v) => (v as number) > 0, "The amount must be more than 0"),
  currency,
  rate: optionalRate,
  paidOn: isoDate(),
  method: z.enum(PAYMENT_METHODS).default("bank_transfer"),
  /** Who in our team paid it (defaults to the person who looks after the supplier). */
  paidById: optionalId,
  reference: optionalText(120),
  note: optionalText(2000),
  /** Which of our accounts it was paid from (same currency). */
  accountId: optionalId,
  /**
   * What our bank charged to send it (same currency): kept as the order's "Bank charges" cost, from the same
   * account (review 24 Nov, M-38: the form had no place for it). Only when it is recorded, not on a change.
   */
  bankCharges: amount().optional(),
  reason: optionalText(500).optional(),
});
export type SupplierPaymentInput = z.infer<typeof supplierPaymentInput>;

/* ---------------------------------------------------------------- expenses */

/**
 * A cost: for one order (freight, inspection…), for a deal (a trip to check
 * products, samples…), spent on a customer (a dinner, tickets to visit them…),
 * or for the company (rent, salaries…). An order's cost is always on its deal
 * and customer, a deal's on its customer. `rate` turns it into the main currency (units
 * of its currency per one main-currency unit); it starts from Settings.
 */
export const expenseInput = z.object({
  orderId: optionalId,
  /** A deal it was spent on (won or lost); an order's deal is filled in. */
  inquiryId: optionalId,
  customerId: optionalId,
  /** The supplier visited or paid for. */
  supplierId: optionalId,
  /** Which of our accounts it was paid from (same currency). */
  accountId: optionalId,
  category: z.enum(EXPENSE_CATEGORIES),
  description: text(200, "Say what it was for"),
  amount: amount().refine((v) => (v as number) > 0, "The amount must be more than 0"),
  currency,
  rate: optionalRate,
  spentOn: isoDate(),
  paidById: optionalId,
  reference: optionalText(120),
  note: optionalText(2000),
  /**
   * On an order: the step it belongs to (null: none). Left out on a change: kept;
   * on a new expense: the usual step of its kind.
   */
  step: z.preprocess(STORED.step.input, z.enum(FLOW_STEPS).nullish()),
  /** Who bears it: us (profit), the customer (added to what they owe) or the supplier (taken off what we owe it; needs `supplierId`). */
  borneBy: z.preprocess(STORED.bearer.input, z.enum(EXPENSE_BEARERS).optional()),
  /** Paid by `paidById` from their own money: shows under "To repay" until it is repaid. */
  ownMoney: optionalBool,
  /** A cost known and not paid yet (a forwarder's bill): it counts at once and shows as "to pay" until it is paid. */
  payLater: optionalBool,
  /** Who we owe it to, in words (the forwarder, the insurer). Left out on a change: kept. */
  payee: optionalText(120).optional(),
  /** A cost of the company that comes every month: next month's is proposed by itself. Left out on a change: kept. */
  repeats: optionalBool,
  /** Confirming a proposed month: the chain it belongs to. */
  repeatKey: optionalId,
  reason: optionalText(500).optional(),
});
export type ExpenseInput = z.infer<typeof expenseInput>;

/** Paying a bill, or paying back someone who paid an expense from their own money: the day and the account it left from. */
export const repayInput = z.object({
  repaidOn: isoDate(),
  /** Which of our accounts the money left from (same currency as the expense). */
  accountId: optionalId,
});
export type RepayInput = z.infer<typeof repayInput>;

export const voidInput = z.object({ reason: text(500, "Say why it is removed") });

/* ---------------------------------------------------------------- cash book */

/** A place money is kept, in one currency, with what was in it on a day. */
export const moneyAccountInput = z.object({
  name: text(80, "Name the account, e.g. Meezan Bank USD"),
  kind: z.enum(MONEY_ACCOUNT_KINDS).default("bank"),
  currency,
  openingBalance: amountOr(0),
  openingOn: isoDate(),
  note: optionalText(500),
  archived: bool.optional(),
  /** Units of the currency per 1 of the main one, when Settings has no rate for it yet: kept in Settings. */
  rate: optionalRate.optional().transform((v) => v ?? null),
});
export type MoneyAccountInput = z.infer<typeof moneyAccountInput>;

/** Money moved between two of our accounts; `amountIn` differs when the currencies do (dollars changed into rupees). */
export const transferInput = z
  .object({
    fromAccountId: id("Choose where the money left"),
    toAccountId: id("Choose where it arrived"),
    amountOut: amount().refine((v) => (v as number) > 0, "The amount must be more than 0"),
    amountIn: optionalAmount,
    transferredOn: isoDate(),
    reference: optionalText(120),
    note: optionalText(500),
  })
  .refine((v) => v.fromAccountId !== v.toAccountId, { message: "Choose two different accounts", path: ["toAccountId"] });
export type TransferInput = z.infer<typeof transferInput>;
