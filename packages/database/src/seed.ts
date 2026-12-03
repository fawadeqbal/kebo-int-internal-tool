/**
 * What every new company starts with (preset roles, its people, settings), and
 * the sample data a demo is filled with. Used by the seed script (pnpm db:seed)
 * and by the API when it creates a company or a demo. Pass a company connection:
 * every row is created in that company.
 */
import { documentTotals, fromMinor, splitDeposit, withTaxMinor, priceForMargin, toMinor } from "@kebo/money";
import { COMPANY_TIME_KEYS, defaultPlan, PRESET_ROLES, readSettings, SETTINGS, type BalanceTerms, type OrderStage, type SettingsKey } from "@kebo/shared";
import { addDays, todayIn } from "@kebo/utils";
import type { PrismaClient } from "./client";
import { nextReference } from "./counters";
import { freezeOrderBuyer, freezeOrderMoney } from "./order-freeze";
import { toDbDate } from "./convert";
import { newCustomer, newSupplier } from "./parties";
import { createPaymentIn, createSupplierPayment } from "./allocations";

/** A company connection (or a transaction on one). */
export type SeedDb = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;
type UserRow = Awaited<ReturnType<PrismaClient["user"]["create"]>>;
export type SeedPeople = { admin: UserRow; manager: UserRow; staff: UserRow };

export interface SeedPerson {
  email: string;
  name: string;
  role: "admin" | "manager" | "staff";
  /** bcrypt hash; "!" for an account that cannot sign in until a password is set. */
  passwordHash: string;
}

/** The person, created if their email is not in the company yet. */
export async function ensureUser(db: SeedDb, p: SeedPerson, log: (m: string) => void = () => undefined) {
  const email = p.email.trim().toLowerCase();
  const existing = await db.user.findFirst({ where: { email } });
  if (existing) return existing;
  const user = await db.user.create({ data: { email, name: p.name, role: p.role, passwordHash: p.passwordHash } });
  log(`${p.role.padEnd(7)} ${email} created`);
  return user;
}

/** What a company starts with apart from its people. */
interface CompanyDefaults {
  /** A new company's own name on its documents (the rest starts blank). */
  companyName?: string;
  /** The company details to start with instead (the seed script's Kebo). */
  profile?: Record<string, unknown>;
  log?: (m: string) => void;
}

/** The preset roles. Safe to run again. */
async function seedRoles(db: SeedDb) {
  for (const [key, r] of Object.entries(PRESET_ROLES)) {
    if (await db.role.findFirst({ where: { key }, select: { key: true } })) continue;
    await db.role.create({
      data: {
        key,
        name: r.name,
        description: r.description,
        permissions: r.superAdmin ? [] : [...r.permissions],
        superAdmin: r.superAdmin,
      },
    });
  }
}

/** The website-form account and every setting with its default. Safe to run again. */
async function seedSettings(db: SeedDb, opts: CompanyDefaults) {
  // The account website inquiries are recorded under; it can never sign in.
  if (!(await db.user.findFirst({ where: { email: "website-form@system.local" }, select: { id: true } }))) {
    await db.user.create({
      data: { email: "website-form@system.local", name: "Website form", role: "staff", isSystem: true, isActive: false, passwordHash: "!" },
    });
  }
  const stored = Object.fromEntries((await db.setting.findMany()).map((s) => [s.key, s.value])) as Partial<Record<SettingsKey, unknown>>;
  const complete = readSettings(stored);
  for (const key of Object.keys(SETTINGS) as SettingsKey[]) {
    if (key in stored) continue;
    let value: unknown = complete[key];
    // A new company: its own name, and none of the defaults' contact details, bank or stamp.
    if (key === "company" && opts.profile) value = { ...(value as Record<string, unknown>), ...opts.profile };
    else if (key === "company" && opts.companyName) value = companyProfile(opts.companyName, value as Record<string, unknown>);
    // Time and dates live on the company row, not here.
    if (key === "company") value = Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => !(COMPANY_TIME_KEYS as readonly string[]).includes(k)));
    await db.setting.create({ data: { key, value: value as object } });
  }
}

/**
 * A company with nobody in it yet: the preset roles, the website-form account
 * and every setting with its default. A platform admin opens it (through their
 * own hidden account) and adds its people. Safe to run again.
 */
export async function seedCompanyDefaults(db: SeedDb, opts: CompanyDefaults = {}) {
  await seedRoles(db);
  await seedSettings(db, opts);
  opts.log?.("roles and settings ready, no people");
}

/**
 * Preset roles, the company's admin (and optionally a manager and staff), the
 * website-form account and every setting with its default. Safe to run again.
 */
export async function seedCompanyBase(
  db: SeedDb,
  opts: CompanyDefaults & {
    admin: SeedPerson;
    manager?: SeedPerson;
    staff?: SeedPerson;
  },
) {
  const log = opts.log ?? (() => undefined);
  await seedRoles(db);
  const admin = await ensureUser(db, opts.admin, log);
  const manager = opts.manager ? await ensureUser(db, opts.manager, log) : admin;
  const staff = opts.staff ? await ensureUser(db, opts.staff, log) : admin;
  await seedSettings(db, opts);
  return { admin, manager, staff } satisfies SeedPeople;
}

/** The company settings for a new company: its name, every text detail blank, and proforma letters from its name. */
function companyProfile(name: string, defaults: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(defaults)) out[k] = typeof v === "string" ? "" : v;
  out.name = name;
  // Proforma numbers start with the company's letters (1 to 6).
  out.proformaPrefix = (name.toUpperCase().match(/[A-Z]+/g) ?? ["CO"])
    .map((w) => w[0])
    .join("")
    .slice(0, 3)
    .padEnd(2, "X");
  return out;
}

/* ---------------------------------------------------------------- sample data (demos, development) */

type Line = {
  description: string;
  model?: string;
  quantity: number;
  unit?: string;
  supplierPrice: number;
  supplier: number;
  type?: "goods" | "charge";
};

export async function seedDemoData(
  db: SeedDb,
  people: SeedPeople,
  opts: { timeZone: string; samplePasswordHash: string; log?: (m: string) => void },
) {
  const log = opts.log ?? (() => undefined);
  const tz = opts.timeZone;
  if ((await db.inquiry.count()) > 0) {
    log("demo data already present, skipped");
    return;
  }
  const today = todayIn(tz);
  const year = Number(today.slice(0, 4));
  const bilal = await ensureUser(
    db,
    { email: "bilal@example.com", name: "Bilal", role: "staff", passwordHash: opts.samplePasswordHash },
    log,
  );
  const sana = await ensureUser(db, { email: "sana@example.com", name: "Sana", role: "staff", passwordHash: opts.samplePasswordHash }, log);

  const customers = await Promise.all(
    [
      { name: "Al-Shifa Pharma Ltd", country: "NG", contact: "Ibrahim Musa", phone: "+2348031234567" },
      { name: "Gulf Foods Trading LLC", country: "AE", contact: "Omar Haddad", phone: "+971501234567" },
      { name: "Karachi Builders", country: "PK", contact: "Usman Tariq", phone: "+923001234567" },
      { name: "Nairobi Agro Supplies", country: "KE", contact: "Grace Wanjiru", phone: "+254712345678" },
    ].map((c) =>
      db.party.create({
        data: newCustomer({
          name: c.name,
          country: c.country,
          createdById: people.manager.id,
          contacts: { create: { name: c.contact, phone: c.phone, whatsapp: c.phone, isPrimary: true } },
        }),
        include: { contacts: true },
      }),
    ),
  );
  const suppliers = await Promise.all(
    ["Jinan Pharma Machinery", "Wenzhou Valve Works", "Qingdao Packaging Co."].map((name) =>
      db.party.create({ data: newSupplier({ name, createdById: people.manager.id }) }),
    ),
  );
  const settings = readSettings({});
  const rate = settings.sales.exchangeRates.CNY ?? 7.1;

  /** A deal with items and (optionally) supplier prices, quotation revisions and an order. */
  async function deal(o: {
    customer: number;
    assignee?: string | null;
    stage: "new" | "sourcing" | "quoted" | "won" | "lost";
    category: string;
    lines: Line[];
    daysAgo: number;
    revisions?: ("sent" | "superseded" | "accepted" | "rejected")[];
    lostReason?: "price_too_high";
    /** The order and how far it got: its stage, what the customer paid, and dates relative to the order day. */
    order?: { stage: OrderStage; paid: "none" | "deposit" | "full"; terms?: BalanceTerms; readyInDays?: number; shippedAfterDays?: number };
  }) {
    const created = addDays(today, -o.daysAgo);
    const customer = customers[o.customer];
    const inquiry = await db.inquiry.create({
      data: {
        refNo: await nextReference(db, "inquiry", year),
        customerId: customer.id,
        contactId: customer.contacts[0].id,
        channel: o.customer % 2 ? "whatsapp" : "website",
        category: o.category,
        title: o.lines[0].description + (o.lines.length > 1 ? ` + ${o.lines.length - 1} more` : ""),
        stage: o.stage,
        lostReason: o.lostReason ?? null,
        assigneeId: o.assignee ?? null,
        createdById: people.staff.id,
        createdAt: toDbDate(created),
        closedAt: o.stage === "won" || o.stage === "lost" ? toDbDate(addDays(created, 6)) : null,
        items: {
          create: o.lines
            .filter((l) => l.type !== "charge")
            .map((l, i) => ({ description: l.description, model: l.model, quantity: l.quantity, unit: l.unit ?? "pcs", sortOrder: i })),
        },
        stageChanges: { create: { toStage: "new", cause: "created", changedById: people.staff.id, changedAt: toDbDate(created) } },
      },
      include: { items: true },
    });
    if (o.stage !== "new") {
      await db.inquiryStageChange.create({
        data: {
          inquiryId: inquiry.id,
          fromStage: "new",
          toStage: o.stage,
          cause: o.stage === "lost" ? "manual" : "demo",
          lostReason: o.lostReason,
          changedById: people.manager.id,
        },
      });
    }
    if (o.stage === "new") return;

    // Supplier prices (CNY, without tax; each item's 13% tax is added on top): one offer per supplier with its lines.
    const costByLine = new Map<number, { lineId: string; costMinor: number; costCny: number; supplier: number }>();
    const offerOf = new Map<number, string>();
    for (const f of [...new Set(o.lines.filter((l) => l.type !== "charge").map((l) => l.supplier))]) {
      const mine = [...o.lines.entries()].filter(([, l]) => l.type !== "charge" && l.supplier === f);
      const fq = await db.supplierQuote.create({
        data: {
          inquiryId: inquiry.id,
          supplierId: suppliers[f].id,
          receivedOn: toDbDate(addDays(created, 2)),
          currency: "CNY",
          // The demo suppliers charge 13% VAT on top of their prices.
          taxRate: 13,
          leadTime: "35 days after deposit",
          createdById: o.assignee ?? people.staff.id,
          lines: {
            create: mine.map(([i, l], k) => ({
              requestedItemId: inquiry.items[i]?.id,
              description: l.description,
              model: l.model,
              quantity: l.quantity,
              unit: l.unit ?? "pcs",
              unitPrice: l.supplierPrice,
              taxRate: 13,
              sortOrder: k,
            })),
          },
        },
        include: { lines: { orderBy: { sortOrder: "asc" } } },
      });
      offerOf.set(f, fq.id);
      for (const [k, [i, l]] of mine.entries()) {
        const costCny = withTaxMinor(toMinor(l.supplierPrice), Number(fq.lines[k].taxRate));
        costByLine.set(i, { lineId: fq.lines[k].id, costMinor: Math.round(costCny / rate), costCny, supplier: f });
      }
    }
    if (!o.revisions?.length) return;

    const quotation = await db.quotation.create({ data: { refNo: await nextReference(db, "quotation", year), inquiryId: inquiry.id } });
    let accepted: { id: string; total: number; lines: Awaited<ReturnType<typeof db.quoteLine.findMany>> } | null = null;
    for (const [n, status] of o.revisions.entries()) {
      const margin = 18 - n * 3; // each revision a little sharper
      const lines = o.lines.map((l, i) => {
        const cost = costByLine.get(i);
        const unitPrice = cost ? priceForMargin(cost.costMinor, margin) : toMinor(l.supplierPrice);
        return { l, i, unitPrice, cost };
      });
      const totals = documentTotals(
        lines.map((x) => ({ quantity: x.l.quantity, unitPrice: fromMinor(x.unitPrice) })),
        0,
      );
      const header = { subtotal: fromMinor(totals.subtotal), total: fromMinor(totals.total) };
      const rev = await db.quotationRevision.create({
        data: {
          quotationId: quotation.id,
          number: n + 1,
          status,
          validUntil: toDbDate(addDays(created, 20 + n * 5)),
          sentOn: toDbDate(addDays(created, 4 + n * 3)),
          answeredOn: status === "accepted" || status === "rejected" ? toDbDate(addDays(created, 6 + n * 3)) : null,
          balanceTerms: o.order?.terms ?? "before_shipment",
          createdById: o.assignee ?? people.staff.id,
        },
      });
      // One option: the offer the goods came from (demo deals use one supplier each), plus our charges.
      const option = await db.quotationOption.create({
        data: {
          revisionId: rev.id,
          letter: "A",
          supplierQuoteId: offerOf.get(o.lines.find((l) => l.type !== "charge")!.supplier) ?? null,
          status: status === "accepted" ? "accepted" : "open",
          leadTime: "35 days after deposit",
          ...header,
          lines: {
            create: lines.map((x, k) => ({
              revisionId: rev.id,
              requestedItemId: x.l.type === "charge" ? null : inquiry.items[x.i]?.id,
              type: x.l.type ?? "goods",
              description: x.l.description,
              model: x.l.model,
              quantity: x.l.quantity,
              unit: x.l.unit ?? "pcs",
              unitPrice: fromMinor(x.unitPrice),
              lineTotal: fromMinor(totals.lines[k].lineTotal),
              unitCost: x.cost ? fromMinor(x.cost.costMinor) : null,
              supplierQuoteLineId: x.cost?.lineId,
              fxRate: x.cost ? rate : null,
              sortOrder: k,
            })),
          },
        },
        include: { lines: { orderBy: { sortOrder: "asc" } } },
      });
      if (status === "accepted") accepted = { id: rev.id, total: totals.total, lines: option.lines };
    }
    if (!accepted || !o.order) return;

    const orderedOn = addDays(created, 6);
    const terms = o.order.terms ?? "before_shipment";
    const shippedOn = o.order.shippedAfterDays === undefined ? null : addDays(orderedOn, o.order.shippedAfterDays);
    const stageSince =
      o.order.stage === "confirmed"
        ? orderedOn
        : o.order.stage === "in_production"
          ? addDays(orderedOn, 5)
          : o.order.stage === "shipped"
            ? shippedOn!
            : addDays(shippedOn ?? orderedOn, 10);
    const order = await db.order.create({
      data: {
        refNo: await nextReference(db, "order", year),
        inquiryId: inquiry.id,
        revisionId: accepted.id,
        customerId: customer.id,
        status: o.order.stage === "done" ? "closed" : "open",
        stage: o.order.stage,
        stageSince: new Date(`${stageSince}T09:00:00Z`),
        closedAt: o.order.stage === "done" ? new Date(`${stageSince}T09:00:00Z`) : null,
        orderedOn: toDbDate(orderedOn),
        currency: "USD",
        total: fromMinor(accepted.total),
        depositPercent: 30,
        balanceTerms: terms,
        incoterm: "FOB",
        incotermPlace: "Qingdao",
        createdById: people.manager.id,
        // The accepted lines, frozen on the order (as the API does on acceptance).
        lines: {
          create: accepted.lines.map((l) => ({
            quoteLineId: l.id,
            type: l.type,
            description: l.description,
            model: l.model,
            quantity: l.quantity,
            unit: l.unit,
            unitPrice: l.unitPrice,
            lineTotal: l.lineTotal,
            unitCost: l.unitCost,
            sortOrder: l.sortOrder,
            // Goods that already left came in from the supplier and were packed.
            ...(shippedOn && l.type === "goods"
              ? {
                  receivedQty: l.quantity,
                  receivedOn: toDbDate(addDays(shippedOn, -5)),
                  packages: Math.max(1, Math.ceil(Number(l.quantity) / 50)),
                  packageType: "Carton",
                  netWeightKg: "480.00",
                  grossWeightKg: "512.50",
                  cbm: "2.400",
                }
              : {}),
          })),
        },
        ...(shippedOn
          ? {
              packedAt: new Date(`${addDays(shippedOn, -2)}T09:00:00Z`),
              shippingMarks: `${customer.name.toUpperCase()}\nMADE IN CHINA`,
              // The shipment that left: its B/L, the day it sailed and the container (FOB Qingdao: loaded there).
              shipments: {
                create: {
                  mode: "sea",
                  status: o.order.stage === "done" ? "arrived" : "departed",
                  blNo: `QDLOS${blSerial++}`,
                  containerNo: "TGHU 882741-3",
                  departedOn: toDbDate(shippedOn),
                  portOfLoading: "Qingdao",
                },
              },
            }
          : {}),
      },
    });
    // What the API freezes on acceptance: supplier prices, costs to reach the basis, the rate.
    await freezeOrderMoney(db, [order.id]);
    await freezeOrderBuyer(db, [order.id], orderedOn);
    // Its history: each stage it went through, in order.
    const flow: OrderStage[] = ["confirmed", "in_production", "shipped", "done"];
    for (const [i, st] of flow.slice(0, flow.indexOf(o.order.stage) + 1).entries()) {
      const at =
        st === "confirmed" ? orderedOn : st === "in_production" ? addDays(orderedOn, 5) : st === "shipped" ? shippedOn! : stageSince;
      await db.orderStageChange.create({
        data: {
          orderId: order.id,
          fromStage: i === 0 ? null : flow[i - 1],
          toStage: st,
          byId: i === 0 ? people.manager.id : (o.assignee ?? people.manager.id),
          at: new Date(`${at}T09:00:00Z`),
        },
      });
    }
    // Each supplier's ready date (one per supplier; the order's is the latest of them).
    if (o.order.readyInDays !== undefined) {
      const readyOn = toDbDate(addDays(orderedOn, o.order.readyInDays));
      const made = await db.orderLine.findMany({ where: { orderId: order.id }, select: { supplierId: true } });
      const ids = [...new Set(made.flatMap((l) => (l.supplierId ? [l.supplierId] : [])))];
      await db.orderSupplier.createMany({ data: (ids.length ? ids : [null]).map((supplierId) => ({ orderId: order.id, supplierId, readyOn })) });
    }
    // The customer's plan from the terms: the deposit on its date, the balance 14 days after the goods leave.
    for (const [k, p] of defaultPlan(accepted.total, 30, orderedOn, 7).entries()) {
      await db.invoice.create({
        data: {
          orderId: order.id,
          label: p.label,
          amount: fromMinor(p.amountMinor),
          dueOn: p.dueOn ? toDbDate(p.dueOn) : null,
          part: p.dueOn ? "deposit" : "balance",
          dueRule: p.dueOn ? "fixed" : "on_ship_plus_days",
          dueDays: p.dueOn ? null : 14,
          sortOrder: k,
        },
      });
    }
    // What we paid the suppliers: 30% once production started, the rest before shipping (CNY, with tax).
    const owed = new Map<number, number>();
    for (const [i, l] of o.lines.entries()) {
      const c = costByLine.get(i);
      if (c) owed.set(c.supplier, (owed.get(c.supplier) ?? 0) + Math.round(c.costCny * Number(l.quantity)));
    }
    for (const [f, cny] of owed) {
      const pay = async (kind: "deposit" | "balance", minor: number, on: string) =>
        createSupplierPayment(db, {
          orderId: order.id,
          orderCurrency: order.currency,
          supplierId: suppliers[f].id,
          kind,
          amount: fromMinor(minor),
          currency: "CNY",
          rate,
          paidOn: toDbDate(on),
          reference: `FP-DEMO-${kind}`,
          recordedById: people.manager.id,
          paidById: o.assignee ?? people.manager.id,
        });
      if (o.order.stage !== "confirmed") await pay("deposit", Math.round(cny * 0.3), addDays(orderedOn, 6));
      if (shippedOn) await pay("balance", cny - Math.round(cny * 0.3), addDays(shippedOn, -3));
    }
    if (shippedOn) {
      await db.expense.create({
        data: {
          orderId: order.id,
          inquiryId: order.inquiryId,
          customerId: customer.id,
          category: "inland_transport",
          description: "Truck from the factory to Qingdao port",
          amount: "3200.00",
          currency: "CNY",
          rate,
          spentOn: toDbDate(addDays(shippedOn, -2)),
          paidById: o.assignee ?? people.manager.id,
          recordedById: people.manager.id,
        },
      });
      await db.expense.create({
        data: {
          orderId: order.id,
          inquiryId: order.inquiryId,
          customerId: customer.id,
          category: "inspection",
          description: "Pre-shipment inspection",
          amount: "280.00",
          currency: "USD",
          rate: 1,
          spentOn: toDbDate(addDays(shippedOn, -4)),
          recordedById: people.manager.id,
        },
      });
    }
    const { deposit, balance } = splitDeposit(accepted.total, 30);
    if (o.order.paid !== "none") {
      await createPaymentIn(db, {
        kind: "deposit",
        orderId: order.id,
        partyId: customer.id,
        amount: fromMinor(deposit - 2500),
        bankCharges: "25.00",
        currency: "USD",
        paidOn: toDbDate(addDays(orderedOn, 4)),
        reference: "TT-DEMO-1",
        recordedById: people.manager.id,
      });
    }
    if (o.order.paid === "full") {
      await createPaymentIn(db, {
        kind: "balance",
        orderId: order.id,
        partyId: customer.id,
        amount: fromMinor(balance),
        currency: "USD",
        paidOn: toDbDate(addDays(shippedOn ?? orderedOn, 3)),
        reference: "TT-DEMO-2",
        recordedById: people.manager.id,
      });
    }
  }

  let blSerial = 240_118;
  await deal({
    customer: 0,
    stage: "new",
    category: "Machinery",
    daysAgo: 0,
    lines: [{ description: "Rotary tablet press, 35 stations", quantity: 1, supplierPrice: 0, supplier: 0 }],
  });
  await deal({
    customer: 3,
    stage: "new",
    category: "Chemicals",
    daysAgo: 3,
    lines: [{ description: "Urea 46% granular", quantity: 50, unit: "ton", supplierPrice: 0, supplier: 2 }],
  });
  await deal({
    customer: 1,
    assignee: bilal.id,
    stage: "sourcing",
    category: "Machinery",
    daysAgo: 2,
    lines: [{ description: "Gate valve DN100 PN16", quantity: 120, supplierPrice: 410, supplier: 1 }],
  });
  await deal({
    customer: 2,
    assignee: sana.id,
    stage: "quoted",
    category: "Building materials",
    daysAgo: 8,
    revisions: ["sent"],
    lines: [{ description: "PVC pipe 110mm, 6m", quantity: 800, supplierPrice: 58, supplier: 2 }],
  });
  await deal({
    customer: 0,
    assignee: bilal.id,
    stage: "quoted",
    category: "Machinery",
    daysAgo: 12,
    revisions: ["superseded", "sent"],
    lines: [
      { description: "Blister packing machine DPP-260", quantity: 1, supplierPrice: 98000, supplier: 0 },
      { description: "Sea freight to Lagos", quantity: 1, supplierPrice: 2400, supplier: 0, type: "charge" },
    ],
  });
  await deal({
    customer: 1,
    assignee: sana.id,
    stage: "lost",
    lostReason: "price_too_high",
    category: "Packaging",
    daysAgo: 20,
    revisions: ["rejected"],
    lines: [{ description: "Shrink film 25 micron", quantity: 10, unit: "ton", supplierPrice: 11000, supplier: 2 }],
  });
  await deal({
    customer: 0,
    assignee: bilal.id,
    stage: "won",
    category: "Machinery",
    daysAgo: 25,
    revisions: ["superseded", "accepted"],
    order: { stage: "in_production", paid: "deposit", readyInDays: 15 },
    lines: [
      { description: "Capsule filling machine NJP-1200", quantity: 2, supplierPrice: 125000, supplier: 0 },
      { description: "Spare parts kit", quantity: 2, supplierPrice: 6000, supplier: 0 },
    ],
  });
  await deal({
    customer: 2,
    assignee: sana.id,
    stage: "won",
    category: "Machinery",
    daysAgo: 30,
    revisions: ["accepted"],
    order: { stage: "confirmed", paid: "none", terms: "against_bl_copy" },
    lines: [{ description: "Butterfly valve DN200", quantity: 60, supplierPrice: 780, supplier: 1 }],
  });
  await deal({
    customer: 3,
    assignee: bilal.id,
    stage: "won",
    category: "Packaging",
    daysAgo: 90,
    revisions: ["accepted"],
    order: { stage: "done", paid: "full", shippedAfterDays: 35 },
    lines: [{ description: "Woven PP bags 50kg", quantity: 100000, supplierPrice: 1.15, supplier: 2 }],
  });
  await deal({
    customer: 1,
    assignee: sana.id,
    stage: "won",
    category: "Machinery",
    daysAgo: 60,
    revisions: ["accepted"],
    order: { stage: "shipped", paid: "deposit", terms: "against_bl_copy", shippedAfterDays: 38 },
    lines: [{ description: "Ball valve DN50, stainless", quantity: 300, supplierPrice: 165, supplier: 1 }],
  });
  // Company costs for the last two months.
  for (const back of [0, 1]) {
    const on = addDays(today, -back * 30);
    await db.expense.create({
      data: {
        category: "rent",
        description: "Office rent, Jining",
        amount: "8000.00",
        currency: "CNY",
        rate,
        spentOn: toDbDate(on),
        recordedById: people.manager.id,
      },
    });
    await db.expense.create({
      data: {
        category: "utilities",
        description: "Phone and internet",
        amount: "450.00",
        currency: "CNY",
        rate,
        spentOn: toDbDate(on),
        recordedById: people.manager.id,
      },
    });
  }
  // Spent on customers before or around their orders: visits, dinners, samples.
  const onCustomer = [
    { customer: 0, category: "travel", description: "Flight to Lagos to visit the plant", amount: "1450.00", currency: "USD", back: 3 },
    { customer: 0, category: "hotel", description: "Hotel in Lagos, 3 nights", amount: "540.00", currency: "USD", back: 2 },
    { customer: 0, category: "meals", description: "Dinner with the customer's buyers", amount: "1200.00", currency: "CNY", back: 1 },
    { customer: 1, category: "samples", description: "Valve samples by courier", amount: "860.00", currency: "CNY", back: 6 },
    { customer: 2, category: "meals", description: "Lunch at the Canton Fair", amount: "680.00", currency: "CNY", back: 0 },
    { customer: 2, category: "gifts", description: "Tea gift set", amount: "420.00", currency: "CNY", back: 0 },
  ] as const;
  // Spent on deals: a supplier trip for a deal we then lost, and a visit before a deal we won.
  const lostDeal = await db.inquiry.findFirst({ where: { stage: "lost" }, select: { id: true, customerId: true } });
  const wonDeal = await db.inquiry.findFirst({
    where: { stage: "won", orders: { some: { status: { not: "cancelled" } } } },
    orderBy: { createdAt: "asc" },
    select: { id: true, customerId: true },
  });
  if (lostDeal)
    await db.expense.create({
      data: {
        inquiryId: lostDeal.id,
        customerId: lostDeal.customerId,
        supplierId: suppliers[2].id,
        category: "travel",
        description: "Train to the film factory to check samples",
        amount: "1650.00",
        currency: "CNY",
        rate,
        spentOn: toDbDate(addDays(today, -22)),
        paidById: people.manager.id,
        recordedById: people.manager.id,
      },
    });
  if (wonDeal)
    await db.expense.create({
      data: {
        inquiryId: wonDeal.id,
        customerId: wonDeal.customerId,
        supplierId: suppliers[0].id,
        category: "travel",
        description: "Visit to the factory with the customer's engineer",
        amount: "2400.00",
        currency: "CNY",
        rate,
        spentOn: toDbDate(addDays(today, -40)),
        paidById: people.manager.id,
        recordedById: people.manager.id,
      },
    });
  for (const e of onCustomer) {
    await db.expense.create({
      data: {
        customerId: customers[e.customer].id,
        category: e.category,
        description: e.description,
        amount: e.amount,
        currency: e.currency,
        rate: e.currency === "USD" ? 1 : rate,
        spentOn: toDbDate(addDays(today, -e.back)),
        paidById: people.manager.id,
        recordedById: people.manager.id,
      },
    });
  }
  // Our accounts, with the demo money put on them by currency (a few expenses left off, to show what still needs an account).
  const opened = toDbDate(addDays(today, -120));
  const usd = await db.moneyAccount.create({
    data: { name: "Bank Alfalah USD", kind: "bank", currency: "USD", openingBalance: "20000.00", openingOn: opened },
  });
  const cny = await db.moneyAccount.create({
    data: { name: "ICBC Jining CNY", kind: "bank", currency: "CNY", openingBalance: "400000.00", openingOn: opened },
  });
  await db.moneyAccount.create({
    data: { name: "Office cash PKR", kind: "cash", currency: "PKR", openingBalance: "150000.00", openingOn: opened },
  });
  await db.moneyMovement.updateMany({ where: { currency: "USD", partyRole: "customer" }, data: { accountId: usd.id } });
  await db.moneyMovement.updateMany({ where: { currency: "CNY", partyRole: "supplier" }, data: { accountId: cny.id } });
  await db.expense.updateMany({
    where: { currency: "CNY", category: { in: ["rent", "utilities", "inland_transport", "travel"] } },
    data: { accountId: cny.id },
  });
  await db.expense.updateMany({ where: { currency: "USD", category: { in: ["inspection", "travel"] } }, data: { accountId: usd.id } });

  // Notes, call logs and follow-ups (Home's "Follow-ups today"): Sana's shipped order and its customer, a
  // factory visit, an inquiry waiting for an answer; one call from yesterday not done yet.
  const shipped = await db.order.findFirst({ where: { stage: "shipped" }, select: { id: true, customerId: true } });
  const quoted = await db.inquiry.findFirst({ where: { stage: "quoted" }, orderBy: { createdAt: "asc" }, select: { id: true, customerId: true } });
  const contactOf = (customerId: string) => customers.find((c) => c.id === customerId)?.contacts[0] ?? null;
  const at = (daysBack: number, time: string) => new Date(`${addDays(today, -daysBack)}T${time}:00Z`);
  if (shipped) {
    const contact = contactOf(shipped.customerId);
    await db.note.create({
      data: { orderId: shipped.id, kind: "call", contactId: contact?.id, body: "Says the bank will pay the balance on Thursday.", at: at(1, "04:02"), authorId: sana.id },
    });
    await db.note.create({
      data: { customerId: shipped.customerId, kind: "visit", contactId: contact?.id, body: "Asked for a second line next year.", at: at(6, "07:30"), authorId: sana.id },
    });
    await db.followUp.create({
      data: { title: `Call ${contact?.name.split(" ")[0] ?? "them"} about the balance`, kind: "call", dueOn: toDbDate(today), dueAt: "11:00", orderId: shipped.id, assigneeId: sana.id, createdById: sana.id },
    });
    await db.followUp.create({
      data: { title: "Send the B/L copy to the bank", kind: "other", dueOn: toDbDate(addDays(today, -1)), orderId: shipped.id, assigneeId: sana.id, createdById: people.manager.id },
    });
  }
  await db.note.create({
    data: { supplierId: suppliers[1].id, kind: "visit", body: "Saw the valves on the test bench; packing starts next week.", at: at(3, "02:00"), authorId: people.manager.id },
  });
  await db.followUp.create({
    data: { title: "Factory visit: final check before packing", kind: "visit", dueOn: toDbDate(today), dueAt: "14:00", place: "Wenzhou", supplierId: suppliers[1].id, assigneeId: sana.id, createdById: people.manager.id },
  });
  if (quoted)
    await db.followUp.create({
      data: { title: "Ask if they decided on the quotation", kind: "call", dueOn: toDbDate(addDays(today, 2)), inquiryId: quoted.id, assigneeId: bilal.id, createdById: bilal.id },
    });
  await db.followUp.create({
    data: { title: "Plan next month's factory visits", kind: "meeting", dueOn: toDbDate(addDays(today, -3)), assigneeId: people.manager.id, createdById: people.manager.id, doneAt: new Date(), doneById: people.manager.id, doneNote: "Two visits, both in Wenzhou." },
  });
  log("demo data created: 4 customers, 3 suppliers, 10 inquiries (orders: 1 confirmed, 1 in production, 1 shipped, 1 done)");
}
