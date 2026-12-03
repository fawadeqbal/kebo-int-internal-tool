import { STORED, withOldKeys } from "./stored-values";
import type {
  AttachmentKind,
  Currency,
  BalanceTerms,
  PartyType,
  ExpenseCategory,
  InquiryChannel,
  InquiryStage,
  LineType,
  LostReason,
  MoneyAccountKind,
  OrderStage,
  PaymentKind,
  PaymentMethod,
  Priority,
  RevisionStatus,
  SentVia,
  SignInResult,
} from "./enums";

/** The words people see, in one place, so anything can be renamed without touching logic. */

export const CURRENCY_LABEL: Record<Currency, string> = { USD: "US dollar", CNY: "Chinese yuan (RMB)", PKR: "Pakistani rupee" };

export const SIGN_IN_RESULT_LABEL: Record<SignInResult, string> = {
  signed_in: "Signed in",
  code_needed: "Password right, code asked",
  wrong_password: "Wrong password",
  unknown_email: "Unknown email",
  wrong_code: "Wrong two-step code",
  locked: "Account locked",
  switched_off: "Account switched off",
  too_many: "Too many attempts",
};

export const INQUIRY_STAGE_LABEL: Record<InquiryStage, string> = {
  new: "New",
  sourcing: "Sourcing",
  quoted: "Quoted",
  won: "Won",
  lost: "Lost",
};

/** One line under each stage: whose turn it is. */
export const CHANNEL_LABEL: Record<InquiryChannel, string> = {
  website: "Website form",
  whatsapp: "WhatsApp",
  wechat: "WeChat",
  email: "Email",
  phone: "Phone",
  visit: "Visit / trade fair",
  other: "Other",
};

export const PRIORITY_LABEL: Record<Priority, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };

export const LOST_REASON_LABEL: Record<LostReason, string> = withOldKeys({
  price_too_high: "Price too high",
  no_reply: "No reply from customer",
  supplier_cannot_supply: "Supplier can't make it or meet the date",
  bought_elsewhere: "Customer bought elsewhere",
  customer_cancelled: "Customer cancelled",
  duplicate_or_spam: "Duplicate or spam",
  other: "Other",
}, STORED.lostReason);

/** Country "ZZ" means not known yet (e.g. a website inquiry): the screens ask for it. */
export const UNKNOWN_COUNTRY = "ZZ";

export const PARTY_TYPE_LABEL: Record<PartyType, string> = { company: "Company", individual: "Individual" };

export const SENT_VIA_LABEL: Record<SentVia, string> = { email: "Email", whatsapp: "WhatsApp", wechat: "WeChat", in_person: "In person", other: "Another way" };
/** In a sentence: "sent 13 Nov by WeChat", "sent 13 Nov in person". */
export const SENT_VIA_TEXT: Record<SentVia, string> = { email: "by email", whatsapp: "by WhatsApp", wechat: "by WeChat", in_person: "in person", other: "another way" };

export const REVISION_STATUS_LABEL: Record<RevisionStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  accepted: "Accepted",
  rejected: "Rejected",
  expired: "Expired",
  superseded: "Replaced by a newer revision",
  void: "Order cancelled",
  not_chosen: "Not chosen",
};

export const ATTACHMENT_KIND_LABEL: Record<AttachmentKind, string> = withOldKeys({ urs: "URS", drawing: "Drawing", photo: "Photo", specification: "Specification", supplier_quote: "Supplier offer", other: "Other" }, STORED.attachmentKind);

export const LINE_TYPE_LABEL: Record<LineType, string> = { goods: "Goods", service: "Service", charge: "Charge (freight, fees)" };

export const BALANCE_TERMS_LABEL: Record<BalanceTerms, string> = {
  before_shipment: "Balance before shipment",
  against_bl_copy: "Balance against B/L copy",
  after_arrival: "Balance after arrival",
  letter_of_credit: "Letter of credit",
};

export const ORDER_STAGE_LABEL: Record<OrderStage, string> = {
  confirmed: "Confirmed",
  in_production: "In production",
  shipped: "Shipped",
  done: "Done",
};

/** One line under each stage: what the order is waiting for. */
export const ORDER_STAGE_HINT: Record<OrderStage, string> = {
  confirmed: "The customer accepted. Waiting for the deposit.",
  in_production: "The deposit came in and the supplier is making the goods.",
  shipped: "The goods are on their way. Waiting for the balance.",
  done: "Fully paid and delivered.",
};

export const PAYMENT_KIND_LABEL: Record<PaymentKind, string> = { deposit: "Deposit", balance: "Balance", other: "Other" };

export const MONEY_ACCOUNT_KIND_LABEL: Record<MoneyAccountKind, string> = { cash: "Cash", bank: "Bank account", wallet: "Wallet" };

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  bank_transfer: "Bank transfer (T/T)",
  letter_of_credit: "Letter of credit (L/C)",
  cash: "Cash",
  cheque: "Cheque",
  online: "Online payment",
  credit: "From the customer's credit",
  other: "Other",
};

export const EXPENSE_CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  travel: "Travel & tickets",
  hotel: "Hotels",
  meals: "Meals & entertainment",
  gifts: "Gifts",
  samples: "Samples",
  freight: "Sea / air freight",
  inland_transport: "Inland transport",
  inspection: "Inspection",
  customs: "Customs & documents",
  insurance: "Insurance",
  courier: "Courier",
  bank_charges: "Bank charges",
  commission: "Commission",
  rent: "Rent",
  salaries: "Salaries",
  utilities: "Electricity, internet & phone",
  office: "Office",
  other: "Other",
};

/** Badge colours by meaning; the UI maps tones to its palette. Colour is never the only signal. */
export type Tone = "neutral" | "info" | "ok" | "warn" | "bad";

/** The same colours as the inquiry record type (records/inquiry.ts INQUIRY.states): New grey, Quoted orange, Lost red. */
export const INQUIRY_STAGE_TONE: Record<InquiryStage, Tone> = { new: "neutral", sourcing: "info", quoted: "warn", won: "ok", lost: "bad" };

export const REVISION_STATUS_TONE: Record<RevisionStatus, Tone> = {
  draft: "neutral",
  sent: "info",
  accepted: "ok",
  rejected: "bad",
  expired: "warn",
  superseded: "neutral",
  void: "neutral",
  not_chosen: "neutral",
};

export const ORDER_STAGE_TONE: Record<OrderStage, Tone> = {
  confirmed: "warn",
  in_production: "info",
  shipped: "info",
  done: "ok",
};

export const PRIORITY_TONE: Record<Priority, Tone> = { low: "neutral", normal: "neutral", high: "warn", urgent: "bad" };
