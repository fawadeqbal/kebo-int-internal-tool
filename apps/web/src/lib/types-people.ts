import type { PartyType, InquiryStage, LostReason, OrderStatus, OrderWord, Permission, Role, SignInResult } from "@kebo/shared";
import type { Person } from "./types";

/** API response shapes for customers, suppliers, people and administration (keep in step with apps/api). */

export interface Contact {
  id: string;
  name: string;
  position: string | null;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  wechat: string | null;
  isPrimary: boolean;
}

export interface CustomerRow {
  id: string;
  /** CUS-0012 */
  code: string | null;
  name: string;
  type: PartyType;
  country: string;
  primaryContact: Contact | null;
  defaultCurrency: string | null;
  openDeals: number;
  openOrders: number;
  /** Every order but the cancelled ones. */
  orders: number;
}

export interface CustomerDetail {
  id: string;
  /** CUS-0012 */
  customerCode: string | null;
  type: PartyType;
  name: string;
  country: string;
  address: string | null;
  taxNo: string | null;
  regNo: string | null;
  /** Letters on documents (proforma numbers); null: from the name. */
  initials: string | null;
  defaultCurrency: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  contacts: Contact[];
  inquiries: {
    id: string;
    refNo: string;
    title: string;
    stage: InquiryStage;
    onHold: boolean;
    createdAt: string;
    assignee: Person | null;
  }[];
  orders: { id: string; refNo: string; status: OrderStatus; word: OrderWord; total: string; currency: string; orderedOn: string }[];
}

export interface Supplier {
  id: string;
  /** SUP-0007 */
  supplierCode: string | null;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  wechat: string | null;
  email: string | null;
  address: string | null;
  bankDetails: string | null;
  notes: string | null;
  /** The person in our team who looks after this supplier. */
  ownerId: string | null;
  owner: { id: string; name: string } | null;
  createdAt: string;
}

export interface SupplierRow extends Supplier {
  _count: { quotes: number };
}

export interface SupplierDetail extends Supplier {
  /** When it last changed: sent back with a save, so one over someone else's change is refused. */
  updatedAt: string;
  quotes: {
    id: string;
    receivedOn: string;
    validUntil: string | null;
    currency: string;
    /** Their own number for the offer. */
    reference: string | null;
    basis: string | null;
    basisPlace: string | null;
    leadTime: string | null;
    inquiry: { id: string; refNo: string; title: string; stage: InquiryStage; lostReason: LostReason | null };
    /** What its lines add up to. */
    total: string;
    words: string;
    /** The quotation that used it (accepted: the customer took that revision). */
    usedIn: { refNo: string; revision: number; accepted: boolean } | null;
    _count: { lines: number };
  }[];
  /** How it works with us: answers when asked for a price, and what it is making now. */
  record: {
    asked: number;
    answered: number;
    declined: number;
    noReply: number;
    avgDaysToAnswer: number | null;
    openOrders: { id: string; refNo: string; customer: string; readyOn: string | null }[];
    /** Every order it made for us (not cancelled), the latest first. */
    orders?: { id: string; refNo: string; customer: string; status: "open" | "closed" | "cancelled"; stage: string; readyOn: string | null }[];
    lateSteps: number;
  };
}

export interface UserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  access: { name: string; superAdmin: boolean; requireTwoStep: boolean };
  isActive: boolean;
  lastLoginAt: string | null;
  totpEnabledAt: string | null;
  createdAt: string;
}

export interface TwoStepStatus {
  on: boolean;
  since: string | null;
  recoveryCodesLeft: number;
  /** Their role needs it: it cannot be turned off. */
  required: boolean;
  roleName: string;
}

/* ---------------------------------------------------------------- security */

/** GET /roles */
export interface RoleRow {
  key: string;
  name: string;
  description: string | null;
  permissions: Permission[];
  superAdmin: boolean;
  /** Admin, Manager, Staff: cannot be removed. */
  preset: boolean;
  /** Made by the company, while its plan leaves out custom roles: its people keep working, but it cannot be changed or given. */
  frozen: boolean;
  /** Saved in the role but not in the company's plan: nobody has them until the plan includes them again. */
  notInPlan: Permission[];
  requireTwoStep: boolean;
  /** Active people in it, and how many of them have no two-step sign-in. */
  people: number;
  withoutTwoStep: number;
  /** The signed-in person may give this role (it allows nothing more than theirs). */
  givable: boolean;
}

/** GET /roles/:key */
export interface RoleDetail extends RoleRow {
  members: { id: string; name: string; email: string; isActive: boolean; totpEnabledAt: string | null; lastLoginAt: string | null }[];
}

/** GET /security/overview */
export interface SecurityOverview {
  liveSessions: number;
  people: number;
  withTwoStep: number;
  failedLastDay: number;
  blockedIpsLastDay: number;
  mustSetUp: { id: string; name: string; role: string }[];
}

/** A signed-in browser or phone (GET /security/sessions, GET /me/sessions). */
export interface SessionRow {
  id: string;
  user: { id: string; name: string; email: string };
  device: string;
  userAgent: string | null;
  ip: string | null;
  signedInAt: string;
  lastSeenAt: string;
  expiresAt: string;
  waitingForCode: boolean;
  current: boolean;
}

/** One sign-in attempt (GET /security/sign-ins, GET /me/sign-ins). */
export interface SignInRow {
  id: string;
  at: string;
  email: string;
  user: { id: string; name: string } | null;
  result: SignInResult;
  detail: string | null;
  ip: string;
  device: string;
}

export interface AuditRow {
  id: string;
  userId: string | null;
  userName: string;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string | null;
  /** What was typed in "Why?", when the change asked for one. */
  reason?: string | null;
  oldValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
  createdAt: string;
}

export interface NotificationItem {
  /** The whole message (what happened, where, who, money, next), for those sent since messages have one shape. */
  message?: { tag?: string; urgent?: boolean } | null;
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

/** GET /insights/facts/owed: what each customer owes us (or we owe each supplier) today, in the main currency. */
export interface Owed {
  side: "receivable" | "payable";
  currency: string;
  today: string;
  rows: { partyId: string; total: string; overdue: string }[];
}

/** GET /security/access-map: each API route and who may call it. */
export type AccessRoute = {
  method: string;
  path: string;
  rule: { kind: "public" } | { kind: "platform" } | { kind: "permissions"; permissions: string[] } | { kind: "signed-in"; rule: string } | { kind: "none" };
};
