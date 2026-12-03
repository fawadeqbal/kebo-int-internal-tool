import { z } from "zod";
import { addDays, type ISODate } from "@kebo/utils";
import { isoDate, optionalDate, optionalText, text } from "./schemas/common";
import { CURRENCIES } from "./enums";
import { leadOrigin } from "./site";
import { STORED, withOldKeys } from "./stored-values";

/* ============================================================================
 * The platform: companies using the app, plans, client inquiries (leads),
 * demos and trials. Shared by the API (rules) and the web (forms, labels).
 * ========================================================================== */

/**
 * Features a plan can switch on or off (the plan's checklist). Inquiries,
 * quotations, orders, payments and documents are in every plan. Companies
 * without a plan have every feature. Each one is hidden in the apps and refused
 * by the API when off.
 */
export const PLAN_FEATURES = withOldKeys({
  excel: "Excel templates, uploads and exports",
  mobile_app: "Mobile app (sign in from the phone app)",
  expenses: "Expenses (costs per order, inquiry, customer and supplier)",
  insights: "Insights (sales, profit and team reports, targets)",
  email_reports: "Email reports (daily summary, monthly numbers)",
  cash_book: "Cash book (money accounts and transfers)",
  custom_roles: "Custom roles (beyond Super Admin, Manager and Staff)",
  audit_log: "Audit log (every change in one place)",
  website_form: "Website form (inquiries straight from their own website)",
  supplier_requests: "Ask suppliers (send the customer's list to suppliers and track who answered)",
  bank_contracts: "Payment routes (bank contract / LC or direct payment, and the payment plan)",
  production: "Supplier production (ready dates and the supplier's steps)",
  shipping: "Shipping (shipments, packing, bill of lading or air waybill, shipping costs)",
  bank_documents: "Documents and bank (the document set and its way through the banks)",
  delivery_sat: "Delivery and SAT (arrival, customs, delivery, site acceptance, claims)",
  orders_board: "Orders board (every open order by stage)",
} as const, STORED.feature);
export type PlanFeature = keyof typeof PLAN_FEATURES;
/** A plan feature's short name ("Expenses"), for badges. */
export const planFeatureName = (f: string) => (PLAN_FEATURES[f as PlanFeature] ?? f).split(" (")[0];

/** The order-flow modules, in every plan when they were added (the platform admin takes them out of a plan or a company). */
export const ORDER_FLOW_FEATURES = ["supplier_requests", "bank_contracts", "production", "shipping", "bank_documents", "delivery_sat", "orders_board"] as const satisfies readonly PlanFeature[];

/**
 * One-click sets of the order-flow modules, for a plan or for one company
 * ("less management"): only the order-flow modules change; the others stay as they are.
 */
export const MODULE_PRESETS = [
  {
    key: "quotes",
    name: "Quotes and orders only",
    hint: "Inquiries, supplier prices, quotations, orders and payments. No shipping, bank or SAT tracking.",
    modules: [] as readonly PlanFeature[],
  },
  {
    key: "simple",
    name: "Simple trading",
    hint: "Adds asking suppliers, production, shipping and the orders board. No bank contracts, bank documents or SAT.",
    modules: ["supplier_requests", "production", "shipping", "orders_board"] as readonly PlanFeature[],
  },
  {
    key: "full",
    name: "Full import flow",
    hint: "Every step: bank contract or LC, production, shipping, documents through the banks, delivery and SAT.",
    modules: ORDER_FLOW_FEATURES as readonly PlanFeature[],
  },
] as const;

/** A plan's (or company's) features with the order-flow modules set to a preset's. */
export const withPreset = (features: readonly string[], preset: (typeof MODULE_PRESETS)[number]) => [
  ...features.filter((f) => !(ORDER_FLOW_FEATURES as readonly string[]).includes(f)),
  ...preset.modules,
];

/** The ready-made plans (made once by a migration; the platform admin changes them freely). The order-flow modules were added to each later. */
export const DEFAULT_PLANS = [
  { name: "Starter", price: 49, maxUsers: 3, maxStorageMb: 2 * 1024, features: ["excel"] },
  {
    name: "Team",
    price: 99,
    maxUsers: 10,
    maxStorageMb: 10 * 1024,
    features: ["excel", "mobile_app", "expenses", "insights", "email_reports"],
  },
  {
    name: "Business",
    price: 199,
    maxUsers: 25,
    maxStorageMb: 50 * 1024,
    features: ["excel", "mobile_app", "expenses", "insights", "email_reports", "cash_book", "custom_roles", "audit_log", "website_form"],
  },
  {
    name: "Unlimited",
    price: 399,
    maxUsers: null,
    maxStorageMb: null,
    features: ["excel", "mobile_app", "expenses", "insights", "email_reports", "cash_book", "custom_roles", "audit_log", "website_form"],
  },
] as const;

/** A request from the RFQ Desk phone app (its user agent), as opposed to a browser. */
export const isMobileApp = (userAgent: string | null | undefined) => /Dart\/|okhttp|kebo app/i.test(userAgent ?? "");

export const PLAN_FEATURE_KEYS = Object.keys(PLAN_FEATURES) as PlanFeature[];

/**
 * The features a company has: its plan's (no plan: every one), less the modules
 * the platform admin switched off for it. Null: no plan and nothing switched off,
 * so every feature, including ones added later.
 */
export const companyFeatures = (planFeatures: readonly string[] | null, featuresOff: readonly string[] = []): string[] | null => {
  if (!planFeatures && !featuresOff.length) return null;
  // A plan or a company saved before R3 of the rename says "factory_requests".
  const off = featuresOff.map((f) => STORED.feature.read(f));
  return (planFeatures ?? PLAN_FEATURE_KEYS).map((f) => STORED.feature.read(f)).filter((f) => !off.includes(f));
};

/** How long things last (days). */
export const LIFECYCLE = {
  demoDays: 3,
  trialDays: 14,
  /** After a demo or trial ends: read-only this long, then switched off. */
  readOnlyDays: 7,
  /** Switched off this long after the read-only days, then deleted (demos and trials only). */
  deleteAfterOffDays: 30,
  /** A client past its paid-until date: a warning this long, then read-only… */
  overdueGraceDays: 7,
  /** …and switched off this many days after the paid-until date. Paying companies are never deleted. */
  overdueOffDays: 30,
  /** A deleted company's short name stays taken this long. */
  nameHoldDays: 90,
  /** After a rename, the old short name keeps working this long. */
  renameRedirectDays: 30,
  /** "Ends tomorrow" emails go this long before the end (hours). */
  endingNoticeHours: 24,
} as const;

/**
 * The kinds of things in a company's history (the platform log), for the History filter
 * and its Excel file: each kind and the log actions it holds.
 */
export const COMPANY_LOG_KINDS = {
  payments: { label: "Payments", actions: ["payment", "payment_removed"] },
  changes: { label: "Changes", actions: ["create", "update", "make_real"] },
  status: { label: "On, off and dates", actions: ["status", "extend", "end", "ending_notice", "delete"] },
  access: { label: "Visits and links", actions: ["open", "password_link", "export"] },
} as const;
export type CompanyLogKind = keyof typeof COMPANY_LOG_KINDS;
/** The kind of a log entry ("other" for an action no kind holds). */
export const companyLogKind = (action: string): CompanyLogKind | "other" =>
  (Object.keys(COMPANY_LOG_KINDS) as CompanyLogKind[]).find((k) => (COMPANY_LOG_KINDS[k].actions as readonly string[]).includes(action)) ?? "other";

/** The kinds of things in the platform log (its list's filter chips): each kind and the log actions it holds. */
export const PLATFORM_LOG_KINDS = {
  companies: {
    label: "Companies",
    actions: ["create", "update", "status", "extend", "end", "ending_notice", "make_real", "delete", "export", "open", "password_link", "payment", "payment_removed"],
  },
  inquiries: { label: "Client inquiries", actions: ["lead", "lead_update", "lead_delete"] },
  plans: { label: "Plans and website", actions: ["plan", "site"] },
  admins: { label: "Platform admins", actions: ["sign_in", "password_change", "password_set", "two_step_on"] },
  server: { label: "Server", actions: ["server_warning"] },
} as const;
export type PlatformLogKind = keyof typeof PLATFORM_LOG_KINDS;
export const platformLogKind = (action: string): PlatformLogKind | "other" =>
  (Object.keys(PLATFORM_LOG_KINDS) as PlatformLogKind[]).find((k) => (PLATFORM_LOG_KINDS[k].actions as readonly string[]).includes(action)) ?? "other";

export const COMPANY_KIND_LABEL = { client: "Client", demo: "Demo", trial: "Trial" } as const;
export const COMPANY_STATUS_LABEL = { active: "Active", read_only: "Read-only", off: "Switched off", deleted: "Deleted" } as const;
export const LEAD_STATUS_LABEL = { new: "New", contacted: "Contacted", demo: "Demo given", client: "Client", lost: "Lost" } as const;
export const LEAD_SOURCE_LABEL = { form: "Demo request", sign_up: "Self sign-up", manual: "Added by hand", contact: "Question" } as const;
export const LEAD_STATUSES = ["new", "contacted", "demo", "client", "lost"] as const;
export type LeadStatusKey = (typeof LEAD_STATUSES)[number];

/* ---------------------------------------------------------------- short names (future addresses) */

/** Names nobody can take: they are, or may become, the platform's own addresses. */
export const RESERVED_SLUGS = new Set([
  "admin",
  "www",
  "api",
  "app",
  "mail",
  "email",
  "smtp",
  "demo",
  "demos",
  "support",
  "help",
  "status",
  "docs",
  "blog",
  "platform",
  "login",
  "signin",
  "signup",
  "sign-up",
  "register",
  "account",
  "accounts",
  "billing",
  "pay",
  "payments",
  "static",
  "assets",
  "cdn",
  "files",
  "media",
  "ftp",
  "test",
  "staging",
  "dev",
  "internal",
  "root",
  "system",
  "rfq",
  "dashboard",
  "console",
  "portal",
  "auth",
  "sso",
  "oauth",
  "webhook",
  "webhooks",
  "ns1",
  "ns2",
  "mx",
  "info",
  "news",
  // What a company's own domain points to (connect.<BASE_DOMAIN>).
  "connect",
  // The marketing site and words it may use later.
  "get",
  "go",
  "try",
  "start",
  "pricing",
  "home",
  "site",
  "web",
  "contact",
  "sales",
  "hello",
]);

export const SLUG_RULE = "3 to 30 characters: small letters, numbers and dashes (not at the start or end)";

/** Why a short name cannot be used, or null when it is fine (uniqueness is checked by the API). */
export function slugProblem(slug: string): string | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/.test(slug)) return `Use ${SLUG_RULE}.`;
  if (slug.includes("--")) return "Two dashes in a row are not allowed.";
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is kept for the platform. Choose another.`;
  return null;
}

/** A short name suggested from a company name ("Acme Trading Co." → "acme-trading"). */
export function suggestSlug(name: string): string {
  const words = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, " ")
    .replace(/_/g, " ")
    .split(/[\s-]+/)
    .filter((w) => w && !["co", "ltd", "llc", "inc", "limited", "company", "corp", "the", "pvt", "gmbh"].includes(w));
  let s = words
    .join("-")
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  if (s.length < 3) s = (s + "-co").replace(/^-/, "").padEnd(3, "x");
  return RESERVED_SLUGS.has(s) ? `${s}-co` : s;
}

export const slugField = z
  .string()
  .trim()
  .toLowerCase()
  .superRefine((v, ctx) => {
    const p = slugProblem(v);
    if (p) ctx.addIssue({ code: "custom", message: p });
  });

/* ---------------------------------------------------------------- addresses */

export type Address = { kind: "root" } | { kind: "admin" } | { kind: "marketing" } | { kind: "company"; slug: string } | { kind: "other" };

/**
 * The marketing site's old sub-address (get.<BASE_DOMAIN>). The site (what RFQ Desk is, plans, request a
 * demo, sign up) is at the plain address <BASE_DOMAIN> now; get. sends people on to it and stays reserved.
 */
export const MARKETING_SUB = "get";

/**
 * What a host name is, with addresses per company: the platform's own address
 * (root: the marketing site), the platform admin's (admin.), the marketing site's old one (get.), a company's
 * (<short name>.), or none of these.
 */
export function addressOf(host: string | null | undefined, baseDomain: string): Address {
  const h = (host ?? "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const base = baseDomain.toLowerCase();
  if (h === base || h === `www.${base}`) return { kind: "root" };
  if (!h.endsWith(`.${base}`)) return { kind: "other" };
  const sub = h.slice(0, -base.length - 1);
  if (sub === "admin") return { kind: "admin" };
  if (sub === MARKETING_SUB) return { kind: "marketing" };
  if (sub.includes(".") || !/^[a-z0-9-]{1,63}$/.test(sub)) return { kind: "other" };
  return { kind: "company", slug: sub };
}

/**
 * A company's address: its own domain when it has connected one ("https://erp.acme.com"), else its address
 * under ours ("https://acme.rfq.example.com"), or the one shared address when there are none.
 */
export const companyOrigin = (slug: string, baseDomain: string | undefined, fallback: string, ownDomain?: string | null) =>
  baseDomain ? `https://${ownDomain || `${slug}.${baseDomain}`}` : fallback.replace(/\/$/, "");

/* ---------------------------------------------------------------- a company's own domain */

/** What a company's own domain is pointed to (one CNAME record): connect.<BASE_DOMAIN>. The same for every company, so renaming a company never breaks its record. */
export const CONNECT_SUB = "connect";
export const connectTarget = (baseDomain: string) => `${CONNECT_SUB}.${baseDomain.toLowerCase()}`;

/**
 * A company's own domain, as it stands: waiting (its record is not found yet, or the address does not answer
 * yet), connected (people work there), lost (it was connected and its record went away: people are back at
 * our address until it returns).
 */
export const OWN_DOMAIN_STATUSES = ["waiting", "connected", "lost"] as const;
export type OwnDomainStatus = (typeof OWN_DOMAIN_STATUSES)[number];
/** What the last check found wrong: the record is not there, or it is and the address does not answer yet. */
export type OwnDomainProblem = "no_record" | "not_answering";

/** A domain as typed, tidied: no "https://", no path, small letters ("HTTPS://ERP.Acme.com/" → "erp.acme.com"). */
export const tidyDomain = (typed: string) =>
  typed
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");

/**
 * Why this cannot be a company's own domain (null: it can). It is a part of a domain the company owns
 * ("erp.acme.com"): the domain itself ("acme.com") cannot carry the record, and our own addresses are ours.
 */
export function domainProblem(domain: string, baseDomain: string): string | null {
  const d = domain;
  const labels = d.split(".");
  const ok = d.length <= 253 && labels.length >= 2 && labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) && /[a-z]/.test(labels.at(-1)!);
  if (!ok) return "Type a domain like erp.yourcompany.com.";
  const base = baseDomain.toLowerCase();
  if (d === base || d.endsWith(`.${base}`)) return "This is one of our own addresses. Type a domain you own.";
  if (labels.length < 3) return `Use a part of your domain, like erp.${d}.`;
  return null;
}

/** GET /company/domain: the company's own domain and the one record that connects it. */
export interface OwnDomainView {
  /** Only a Super Admin (or the platform admin visiting) connects or removes it. */
  canChange: boolean;
  /** The company's address under ours ("acme.rfq.example.com"): always works. */
  ours: string;
  domain: string | null;
  status: OwnDomainStatus | null;
  problem: OwnDomainProblem | null;
  checkedAt: string | null;
  /** Connected since. */
  since: string | null;
  /** Lost: when its record was last seen. */
  lostAt: string | null;
  /** The record to add where the domain is managed. */
  record: { type: "CNAME"; name: string; value: string; zone: string } | null;
}

/** The record for a domain: its first part is the name, the rest is where it is added ("erp" in "acme.com"). */
export function ownDomainRecord(domain: string, baseDomain: string): NonNullable<OwnDomainView["record"]> {
  const [name, ...rest] = domain.split(".");
  return { type: "CNAME", name: name!, value: connectTarget(baseDomain), zone: rest.join(".") };
}

/**
 * What a full look-up of a domain found, step by step (claude/own-domains-admin-design.md): shown on the
 * platform's company page and on connect.<BASE_DOMAIN>'s check page, so whoever looks sees why a domain
 * is not connected yet. A list that is null: that look-up itself failed (the internet, not the record).
 */
export interface DomainDiagnosis {
  domain: string;
  /** Where the record is added ("keboint.com" for "staff.keboint.com"). */
  zone: string;
  /** What the record must point to: connect.<BASE_DOMAIN>. */
  target: string;
  checkedAt: string;
  verdict: DomainVerdict;
  /** The domain itself answers (its website): it exists and its DNS works. */
  zoneAddresses: string[] | null;
  /** What the record points to (CNAME). */
  cname: string[] | null;
  /** Where the address goes in the end. */
  addresses: string[] | null;
  /** Our server's addresses (connect.<BASE_DOMAIN>). */
  ourAddresses: string[] | null;
  /** The domain's nameservers: where its records are kept. */
  nameservers: string[] | null;
  /** The company those nameservers belong to, when we know it ("Cloudflare"). */
  provider: string | null;
}

/**
 * right: points to us; no_record: there is no record of that name; wrong_target: a CNAME to another name;
 * proxied: it answers with Cloudflare's addresses (the orange cloud); other_address: it answers, but not
 * with ours (an A record, or another host); unknown: the look-up failed.
 */
export type DomainVerdict = "right" | "no_record" | "wrong_target" | "proxied" | "other_address" | "unknown";

/** Each verdict in words: a title, and what to do next. */
export const DOMAIN_VERDICT_WORDS: Record<DomainVerdict, { title: string; next: string }> = {
  right: { title: "The record is right", next: "Nothing more to do in DNS. It is connected within 10 minutes, or at once with Check now." },
  no_record: { title: "The record is not there yet", next: "Add the CNAME where the domain's nameservers point, then check again in a few minutes." },
  wrong_target: { title: "The record points somewhere else", next: "Edit the record so its value is the address below." },
  proxied: { title: "The record is behind Cloudflare's proxy", next: "Set the record to DNS only (grey cloud) in Cloudflare › DNS, and save." },
  other_address: { title: "The address points somewhere else", next: "Remove the A record (or other record) with this name and add the CNAME instead." },
  unknown: { title: "The look-up did not answer", next: "Nothing is known: try again in a minute." },
};

/** Who keeps a domain's records, from its nameservers (null: we do not know the name). */
export function dnsProvider(nameservers: string[]): string | null {
  const known: [RegExp, string][] = [
    [/\.ns\.cloudflare\.com$/, "Cloudflare"],
    [/\.domaincontrol\.com$/, "GoDaddy"],
    [/\.registrar-servers\.com$/, "Namecheap"],
    [/(\.dns-parking\.com|\.hostinger\.com)$/, "Hostinger"],
    [/\.awsdns-[\d]+\./, "Amazon Route 53"],
    [/\.googledomains\.com$|\.google\.com$/, "Google"],
    [/\.azure-dns\./, "Azure DNS"],
    [/\.digitalocean\.com$/, "DigitalOcean"],
    [/\.hetzner\.(com|de)$/, "Hetzner"],
    [/\.vercel-dns\.com$/, "Vercel"],
    [/\.wixdns\.net$/, "Wix"],
    [/\.squarespacedns\.com$/, "Squarespace"],
    [/\.bluehost\.com$/, "Bluehost"],
    [/\.hostgator\.com$/, "HostGator"],
    [/\.siteground\.net$/, "SiteGround"],
    [/\.namesilo\.com$/, "NameSilo"],
    [/\.porkbun\.com$/, "Porkbun"],
    [/\.ovh\.net$/, "OVH"],
    [/\.name\.com$/, "Name.com"],
  ];
  for (const ns of nameservers.map((n) => n.toLowerCase().replace(/\.$/, ""))) {
    const hit = known.find(([re]) => re.test(ns));
    if (hit) return hit[1];
  }
  return null;
}

export const adminOrigin = (baseDomain: string | undefined, fallback: string) =>
  baseDomain ? `https://admin.${baseDomain}` : fallback.replace(/\/$/, "");
/** The marketing site: the plain address itself ("https://rfq.example.com"). */
export const marketingOrigin = (baseDomain: string | undefined, fallback: string) => (baseDomain ? `https://${baseDomain}` : fallback.replace(/\/$/, ""));

/* ---------------------------------------------------------------- lifecycle */

export interface LifecycleInput {
  kind: "client" | "demo" | "trial";
  status: "active" | "read_only" | "off" | "deleted";
  statusManual: boolean;
  endsAt: Date | null;
  /** Paid until (clients). */
  renewsOn: ISODate | null;
  endingNoticeFor: Date | null;
  /** A subscription payment was ever recorded for it. */
  hasPayments: boolean;
}

export type LifecycleStep =
  | { do: "nothing" }
  | { do: "status"; status: "active" | "read_only" | "off"; reason: string | null }
  | { do: "delete"; reason: string }
  | { do: "ending_notice" };

const DAY = 86_400_000;

/**
 * What the automatic rules do to a company now. Demos and trials: read-only when
 * they end, switched off after the read-only days, deleted after the off days.
 * Clients: a warning once past the paid-until date, read-only after the grace
 * days, switched off later; never deleted. A status the platform admin set by
 * hand is left alone. A demo or trial is never deleted by the rules when its
 * status was set by hand, when it has paid (any payment recorded), or when it
 * has a paid-until date not yet passed: it stays switched off for the platform
 * admin to decide.
 */
export function lifecycleStep(c: LifecycleInput, now: Date, today: ISODate): LifecycleStep {
  if (c.status === "deleted") return { do: "nothing" };
  const want = (status: "active" | "read_only" | "off", reason: string | null): LifecycleStep =>
    c.statusManual || c.status === status ? { do: "nothing" } : { do: "status", status, reason };
  if (c.kind === "demo" || c.kind === "trial") {
    const what = c.kind === "demo" ? "demo" : "trial";
    if (!c.endsAt) return want("active", null);
    const ended = now.getTime() - c.endsAt.getTime();
    if (ended < 0) {
      if (-ended <= LIFECYCLE.endingNoticeHours * 3_600_000 && c.endingNoticeFor?.getTime() !== c.endsAt.getTime())
        return { do: "ending_notice" };
      return want("active", null);
    }
    if (ended >= (LIFECYCLE.readOnlyDays + LIFECYCLE.deleteAfterOffDays) * DAY) {
      const keep = c.statusManual || c.hasPayments || (c.renewsOn !== null && today <= c.renewsOn);
      if (keep) return want("off", `The ${what} has ended`);
      return { do: "delete", reason: `The ${what} ended ${LIFECYCLE.readOnlyDays + LIFECYCLE.deleteAfterOffDays} days ago` };
    }
    if (ended >= LIFECYCLE.readOnlyDays * DAY) return want("off", `The ${what} has ended`);
    return want("read_only", `The ${what} has ended`);
  }
  if (!c.renewsOn || today <= c.renewsOn) return want("active", null);
  if (today > addDays(c.renewsOn, LIFECYCLE.overdueOffDays)) return want("off", "Payment overdue");
  if (today > addDays(c.renewsOn, LIFECYCLE.overdueGraceDays)) return want("read_only", "Payment overdue");
  return want("active", null);
}

/** The subscription's state as the platform admin reads it. */
export function billingState(
  c: { kind: string; status: string; renewsOn: ISODate | null },
  today: ISODate,
): "trial" | "active" | "overdue" | "off" {
  if (c.status === "off" || c.status === "deleted") return "off";
  if (c.kind !== "client") return "trial";
  if (c.renewsOn && today > c.renewsOn) return "overdue";
  return "active";
}
export const BILLING_LABEL = { trial: "Trial", active: "Active", overdue: "Overdue", off: "Off" } as const;

/* ---------------------------------------------------------------- inputs */

const email = z.string().trim().toLowerCase().email("Enter a valid email").max(254);

/** At least 10 characters with a letter and a digit (the same rule as for people in a company). */
export const newPasswordField = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(200)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), "Use letters and at least one number");

/** The public "Request a demo" form. */
export const demoRequestInput = z.object({
  companyName: text(160, "Enter your company's name"),
  name: text(120, "Enter your name"),
  email,
  phone: optionalText(40),
  country: optionalText(80),
  teamSize: z
    .enum(["1-5", "6-20", "21-50", "51+"])
    .nullish()
    .transform((v) => v ?? null),
  message: optionalText(2000),
  /** Bot check token (Cloudflare Turnstile) when it is switched on. */
  botToken: z.string().max(4000).nullish(),
  /** A hidden field people never fill in: bots do. */
  website: z.string().max(200).nullish(),
  /** Where they came from (campaign tags, the referring site, the page and button). */
  origin: leadOrigin,
});
export type DemoRequestInput = z.infer<typeof demoRequestInput>;

export const leadInput = demoRequestInput.omit({ botToken: true, website: true, origin: true });
/** A change to a lead: only the fields sent change (a field left out stays as it is; sent empty, it is cleared). */
export const leadUpdateInput = z.object({
  status: z.enum(LEAD_STATUSES).optional(),
  lostReason: optionalText(300).optional(),
  followUpOn: optionalDate.optional(),
  companyName: text(160).optional(),
  name: text(120).optional(),
  email: email.optional(),
  phone: optionalText(40).optional(),
  country: optionalText(80).optional(),
  teamSize: z
    .enum(["1-5", "6-20", "21-50", "51+"])
    .or(z.literal(""))
    .nullish()
    .transform((v) => v || null)
    .optional(),
  message: optionalText(2000).optional(),
});
export const leadNoteInput = z.object({ text: text(4000, "Write the note") });

const optionalInt = z.preprocess(
  (v) => (v === "" || v === null || v === undefined ? null : v),
  z.coerce.number().int().min(1).max(1_000_000).nullable(),
);

export const planInput = z.object({
  name: text(60, "Name the plan"),
  description: optionalText(300),
  price: z.coerce.number().min(0).max(1_000_000),
  currency: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.enum(CURRENCIES)).default("USD"),
  period: z.enum(["month", "year"]).default("month"),
  maxUsers: optionalInt,
  maxStorageMb: optionalInt,
  features: z.array(z.preprocess(STORED.feature.input, z.enum(PLAN_FEATURE_KEYS as [PlanFeature, ...PlanFeature[]]))).default([]),
  isActive: z.boolean().default(true),
});
export type PlanInput = z.infer<typeof planInput>;

/** A company made by the platform admin (a client, or a demo). */
export const companyCreateInput = z.object({
  name: text(120, "Enter the company's name"),
  slug: slugField,
  kind: z.enum(["client", "demo"]).default("client"),
  planId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  adminName: text(120, "Enter the tenant admin's name"),
  adminEmail: email,
  /** Demos: fill with sample customers, suppliers and inquiries. */
  sampleData: z.boolean().default(false),
  /** Demos: how many days (default 3). */
  days: z.coerce.number().int().min(1).max(60).nullish(),
  /** Clients: paid until. */
  renewsOn: optionalDate,
  leadId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  notes: optionalText(2000),
});
export type CompanyCreateInput = z.infer<typeof companyCreateInput>;

export const companyUpdateInput = z.object({
  name: text(120).optional(),
  slug: slugField.optional(),
  planId: z.uuid().nullish(),
  renewsOn: optionalDate.optional(),
  contactName: optionalText(120).optional(),
  contactEmail: z
    .string()
    .trim()
    .toLowerCase()
    .email()
    .max(254)
    .nullish()
    .or(z.literal(""))
    .transform((v) => v || null)
    .optional(),
  /** The main contact's phone or WhatsApp, with the country code. */
  contactPhone: optionalText(40).optional(),
  notes: optionalText(2000).optional(),
  /** Modules switched off for this company, whatever its plan includes. */
  featuresOff: z.array(z.preprocess(STORED.feature.input, z.enum(Object.keys(PLAN_FEATURES) as [PlanFeature, ...PlanFeature[]]))).max(40).optional(),
});

export const companyStatusInput = z.object({
  /** active: on; read_only; off. auto: back to the automatic rules. */
  status: z.enum(["active", "read_only", "off", "auto"]),
  reason: optionalText(200),
});

export const extendInput = z.object({ days: z.coerce.number().int().min(1).max(90) });
export const makeRealInput = z.object({
  keepData: z.boolean(),
  planId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  renewsOn: optionalDate,
});

export const subscriptionPaymentInput = z.object({
  amount: z.coerce.number().positive("Enter the amount").max(10_000_000),
  currency: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.enum(CURRENCIES)).default("USD"),
  paidOn: isoDate(),
  paidUntil: isoDate("Enter the new paid-until date"),
  note: optionalText(300),
});

/** Self sign-up: a trial company with the person as its tenant admin. */
export const signUpInput = z.object({
  companyName: text(160, "Enter your company's name"),
  slug: slugField,
  name: text(120, "Enter your name"),
  email,
  password: newPasswordField,
  botToken: z.string().max(4000).nullish(),
  website: z.string().max(200).nullish(),
  origin: leadOrigin,
});
export type SignUpInput = z.infer<typeof signUpInput>;

export const setPasswordInput = z.object({
  token: z.string().min(20).max(2000),
  password: newPasswordField,
});
