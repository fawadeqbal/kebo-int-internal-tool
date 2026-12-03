import "server-only";
import {
  CHANNEL_LABEL,
  PARTY_TYPE_LABEL,
  EXPENSE_CATEGORY_LABEL,
  INQUIRY_STAGE_LABEL,
  ORDER_STAGE_LABEL,
  PAYMENT_STATUS_LABEL,
  PRIORITY_LABEL,
  REVISION_STATUS_LABEL,
  type PaymentRow,
} from "@kebo/shared";
import { fromMinor, landedUnitCosts, toMinor } from "@kebo/money";
import { api } from "./api";
import { countryName } from "./countries";
import type { SheetCol, SheetSpec } from "./sheet-spec";
import type { DealDetail, DealRow, Paged } from "./types";
import type { ReportView } from "./types-deals";
import type { OrderRow, RevisionDoc } from "./types-orders";
import type { AuditRow, CustomerRow, SupplierRow } from "./types-people";
import type { CashBook, ExpenseList, Payable } from "./types-money";
import type { Receivables } from "./types-insights";
import type { LedgerListRow, LedgerParty } from "./types-ledger";
import { insightsSheets } from "@/features/reports/data";
import { UUID } from "@/lib/ids";
import { PURCHASE_ORDER_STATUS } from "@/lib/purchase-orders";
import { dateIn, formatTime } from "@kebo/utils";
import { companyToday, currentZone } from "@/lib/format";

/**
 * The lists as Excel files: every row the person may see with the filters on
 * screen (not only the page shown). The API decides what each person sees.
 */

type Q = Record<string, string | undefined>;

/** Asked for something that is not there (a bad id). */
export class ExportNotFound extends Error {}
type Cell = string | number | null;

const num = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
/** A day in the file: "2026-11-14" (sorts and filters in Excel), a moment's day in the company's time. */
const day = (v: string | null | undefined) => (v ? (v.length === 10 ? v : dateIn(new Date(v), currentZone())) : null);
/** A moment in the file: "2026-11-14 15:30", company time. */
const when = (v: string) => `${dateIn(new Date(v), currentZone())} ${formatTime(v, { zone: currentZone(), date: "yyyy_mm_dd", time: "24h" })}`;
const text = (h: string, width = 16): SheetCol => ({ header: h, width });
const money = (h: string): SheetCol => ({ header: h, kind: "number", width: 14 });
const count = (h: string): SheetCol => ({ header: h, kind: "number", width: 10 });

/** Every page of a paged list (100 at a time, up to 10,000 rows): exports, and pick lists that must hold them all. */
export async function allPages<T>(path: string, query: Q): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; page <= 100; page++) {
    const r = await api.get<Paged<T>>(path, { ...query, page, pageSize: 100 });
    rows.push(...r.rows);
    if (rows.length >= r.total || r.rows.length === 0) break;
  }
  return rows;
}

const stamp = () => companyToday();

async function deals(q: Q): Promise<SheetSpec> {
  const stage = q.stage ?? "open";
  const rows = await allPages<DealRow>("/inquiries", {
    // Select's export: the ticked ones, whatever their stage.
    stage: stage === "all" || q.ids ? undefined : stage,
    ids: q.ids,
    q: q.q,
    assignee: q.assignee,
    customerId: q.customer ?? q.customerId,
    sort: q.sort,
    priority: q.priority,
    channel: q.channel,
    category: q.category,
  });
  return {
    name: `Inquiries ${stamp()}`,
    title: "Inquiries",
    columns: [
      text("Inquiry no.", 14),
      text("Title", 36),
      text("Customer", 28),
      text("Country", 14),
      text("Stage", 12),
      text("Priority", 10),
      text("Channel", 11),
      text("Category", 18),
      count("Items"),
      text("Responsible person", 16),
      text("Received on", 12),
      text("Required by", 12),
      text("Quotation", 14),
      text("Quotation status", 14),
      money("Quotation total"),
      text("Currency", 9),
      text("Order", 14),
    ],
    rows: rows.map((d): Cell[] => [
      d.refNo,
      d.title,
      d.customer.name,
      countryName(d.customer.country),
      `${INQUIRY_STAGE_LABEL[d.stage]}${d.onHold ? " (on hold)" : ""}`,
      PRIORITY_LABEL[d.priority],
      CHANNEL_LABEL[d.channel],
      d.category,
      d.items,
      d.assignee?.name ?? null,
      day(d.createdAt),
      day(d.requiredBy),
      d.quotation ? `${d.quotation.refNo}${d.quotation.latest ? ` R${d.quotation.latest.number}` : ""}` : null,
      d.quotation?.latest ? REVISION_STATUS_LABEL[d.quotation.latest.status] : null,
      num(d.quotation?.latest?.total),
      d.quotation?.latest?.currency ?? null,
      d.order?.refNo ?? null,
    ]),
  };
}

async function orders(q: Q): Promise<SheetSpec> {
  const mine = q.mine === "1" ? "true" : undefined;
  const cancelled = q.view === "cancelled" || q.status === "cancelled";
  // From the list: what its status chip and search show. Without one (older links): open and done.
  // Every filter the list has (review 24 Nov: a customer filter with 8 rows on screen exported 532).
  const rows = q.status
    ? await allPages<OrderRow>("/orders/page", { status: q.status, stage: q.stage, customer: q.customer, assignee: q.assignee, mine, q: q.q })
    : cancelled
      ? await api.get<OrderRow[]>("/orders", { status: "cancelled", mine })
      : [
          ...(await api.get<OrderRow[]>("/orders", { status: "open", mine })),
          ...(await api.get<OrderRow[]>("/orders", { status: "closed", mine })),
        ];
  const title = cancelled ? "Cancelled orders" : q.status === "late" ? "Late orders" : q.status === "open" ? "Open orders" : q.status === "closed" ? "Done orders" : "Orders";
  return {
    name: `${title} ${stamp()}`,
    title,
    columns: [
      text("Order no.", 14),
      text("Customer", 28),
      text("Country", 14),
      text("Inquiry", 14),
      text("Inquiry title", 30),
      text("Responsible person", 16),
      text("Where it stands", 14),
      text("Ordered on", 12),
      text("Ready on", 12),
      text("Shipped on", 12),
      text("Currency", 9),
      money("Total"),
      money("Received"),
      money("Still due"),
      text("Needs now", 30),
      text("Needed by", 12),
    ],
    rows: rows.map((o): Cell[] => [
      o.refNo,
      o.customer.name,
      countryName(o.customer.country),
      o.inquiry.refNo,
      o.inquiry.title,
      o.inquiry.assignee?.name ?? null,
      // The one word the list, the board and the order show.
      o.word,
      day(o.orderedOn),
      day(o.readyOn),
      day(o.shippedOn),
      o.currency,
      num(o.total),
      num(o.received),
      num(o.due),
      o.needs?.title ?? null,
      day(o.needs?.due),
    ]),
  };
}

async function customers(q: Q): Promise<SheetSpec> {
  const rows = await allPages<CustomerRow>("/customers", { q: q.q, country: q.country, currency: q.currency, type: q.type, status: q.status, archived: q.archived, ids: q.ids });
  return {
    name: `Customers ${stamp()}`,
    title: "Customers",
    columns: [
      text("Customer name", 32),
      text("Type", 11),
      text("Country", 18),
      text("Contact name", 22),
      text("Position"),
      text("Email", 26),
      text("Phone", 18),
      text("WhatsApp", 18),
      text("WeChat"),
      count("Open inquiries"),
      count("Open orders"),
    ],
    rows: rows.map((c): Cell[] => [
      c.name,
      PARTY_TYPE_LABEL[c.type],
      countryName(c.country),
      c.primaryContact?.name ?? null,
      c.primaryContact?.position ?? null,
      c.primaryContact?.email ?? null,
      c.primaryContact?.phone ?? null,
      c.primaryContact?.whatsapp ?? null,
      c.primaryContact?.wechat ?? null,
      c.openDeals,
      c.openOrders,
    ]),
  };
}

async function suppliers(q: Q): Promise<SheetSpec> {
  const rows = await allPages<SupplierRow>("/suppliers", { q: q.q, mine: q.mine === "1" ? "true" : undefined, city: q.city, owner: q.owner, status: q.status });
  return {
    name: `Suppliers ${stamp()}`,
    title: "Suppliers",
    columns: [
      text("Supplier name", 32),
      text("Contact person", 22),
      text("Phone", 18),
      text("Email", 26),
      text("WeChat"),
      text("Address", 36),
      text("Bank details", 36),
      text("Notes", 30),
      text("Looked after by"),
      count("Offers"),
    ],
    rows: rows.map((f): Cell[] => [
      f.name,
      f.contactPerson,
      f.phone,
      f.email,
      f.wechat,
      f.address,
      f.bankDetails,
      f.notes,
      f.owner?.name ?? null,
      f._count.quotes,
    ]),
  };
}

async function receivables(): Promise<SheetSpec> {
  const r = await api.get<Receivables>("/money/receivables");
  return {
    name: `Owed to us ${stamp()}`,
    title: "Owed to us",
    columns: [
      text("Order no.", 14),
      text("Customer", 28),
      text("Responsible person"),
      text("Stage", 13),
      text("Currency", 9),
      money("Total"),
      money("Received"),
      money("Still due"),
      money("Overdue"),
      count("Days late"),
      text("Next payment", 22),
      money("Next amount"),
      text("Next due on", 12),
      text("Last paid", 12),
    ],
    rows: r.rows.map((o): Cell[] => [
      o.refNo,
      o.customer.name,
      o.handledBy?.name ?? null,
      o.closed ? "Done" : ORDER_STAGE_LABEL[o.stage],
      o.currency,
      num(o.total),
      num(o.received),
      num(o.due),
      num(o.overdue),
      o.daysLate || null,
      o.next?.label ?? null,
      num(o.next?.open),
      day(o.next?.dueOn),
      day(o.lastPaid),
    ]),
  };
}

async function payables(q: Q): Promise<SheetSpec> {
  const rows = await api.get<Payable[]>("/money/payables", { mine: q.mine === "1" ? "true" : undefined });
  return {
    name: `To pay suppliers ${stamp()}`,
    title: "To pay",
    columns: [
      text("Supplier", 30),
      text("Looked after by"),
      text("Currency", 9),
      money("Owed"),
      money("Paid"),
      money("To pay"),
      text("Orders", 40),
    ],
    rows: rows.map((p): Cell[] => [
      p.supplier.name,
      p.lookedAfterBy?.name ?? null,
      p.currency,
      num(p.owed),
      num(p.paid),
      num(p.toPay),
      p.orders.map((o) => `${o.refNo} (${o.customer}): ${o.toPay}`).join("; ") || null,
    ]),
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const okDay = (v: string | undefined) => (v && DAY_RE.test(v) ? v : undefined);

/** Finance › Ledger: every row the filters keep (both sides of each entry), in the entry's currency and the main one. */
async function ledger(q: Q): Promise<SheetSpec> {
  const rows = await allPages<LedgerListRow>("/ledger/entries", {
    from: okDay(q.from),
    to: okDay(q.to),
    type: q.type,
    currency: q.cur,
    removed: q.removed === "0" ? "false" : undefined,
    account: q.account,
    orderId: q.order && UUID_RE.test(q.order) ? q.order : undefined,
  });
  return {
    name: `Ledger ${okDay(q.from) ?? ""} ${okDay(q.to) ?? stamp()}`.trim(),
    title: "Ledger",
    columns: [
      count("Entry"),
      text("Day", 12),
      text("Type", 14),
      text("Reference", 18),
      text("Account", 28),
      text("With", 24),
      text("Order", 14),
      money("Debit"),
      money("Credit"),
      text("Currency", 9),
      { header: "Rate", kind: "number", width: 12 },
      money("Debit (main)"),
      money("Credit (main)"),
      text("What", 40),
      text("Removed on", 12),
      text("Reason", 28),
    ],
    rows: rows.map((r): Cell[] => [
      r.entryNo,
      r.date,
      r.typeLabel,
      r.ref,
      r.accountLabel,
      r.with?.name ?? null,
      r.order?.refNo ?? null,
      num(r.debit) || null,
      num(r.credit) || null,
      r.currency,
      r.rate,
      num(r.debitBase) || null,
      num(r.creditBase) || null,
      r.memo,
      r.removed?.on ?? null,
      r.reason,
    ]),
  };
}

/** One customer's, supplier's or person's ledger: opening, every row with the balance after it, closing. */
async function ledgerParty(q: Q): Promise<SheetSpec> {
  // "factory": a link from before R3 of the rename.
  const asked = q.kind === "factory" ? "supplier" : q.kind;
  const kind = asked === "customer" || asked === "supplier" || asked === "staff" ? asked : null;
  if (!kind || !q.id || !UUID_RE.test(q.id)) throw new ExportNotFound();
  const p = await api.get<LedgerParty>(`/ledger/parties/${kind}/${q.id}`, { from: okDay(q.from), to: okDay(q.to), onlyOpen: q.open === "1" ? "true" : undefined });
  const multi = p.currencies.length > 1;
  return {
    name: `Ledger ${p.party.name} ${p.from} ${p.to}`,
    title: `${p.party.name} (${p.from} – ${p.to})`,
    columns: [text("Day", 12), text("What", 44), text("Type", 14), text("Reference", 18), text("Order", 14), text("Currency", 9), money(kind === "customer" ? "They owe" : "Paid / taken off"), money(kind === "customer" ? "Paid" : "Owed"), money("Balance")],
    rows: [
      ...p.currencies.map((c): Cell[] => [p.from, `Opening balance${multi ? ` (${c.currency})` : ""}`, null, null, null, c.currency, null, null, num(c.opening)]),
      ...p.rows.map((r): Cell[] => [r.date, r.memo, r.typeLabel, r.ref, r.order?.refNo ?? null, r.currency, num(r.debit) || null, num(r.credit) || null, num(r.balance)]),
      ...p.currencies.map((c): Cell[] => [p.to, `Closing balance${multi ? ` (${c.currency})` : ""}`, null, null, null, c.currency, null, null, num(c.closing)]),
    ],
  };
}

const CASH_KIND: Record<string, string> = {
  in: "Money in",
  supplier: "Paid to supplier",
  expense: "Expense",
  transfer_out: "Transfer out",
  transfer_in: "Transfer in",
  refund: "Credit refunded",
};

async function cashBook(q: Q): Promise<SheetSpec> {
  const b = await api.get<CashBook>("/money/cash-book", { from: q.from, to: q.to, account: q.account, currency: q.currency });
  const balance = !!b.account;
  return {
    name: `Cash book ${b.account ? `${b.account.name} ` : ""}${b.from} to ${b.to}`,
    title: "Cash book",
    columns: [
      text("Date", 12),
      text("Kind", 15),
      text("What", 36),
      text("Party", 24),
      text("Account", 18),
      text("Reference", 16),
      text("Currency", 9),
      money("In"),
      money("Out"),
      ...(balance ? [money("Balance")] : []),
      text("Voided", 8),
    ],
    rows: [
      ...(balance && b.opening !== null
        ? [[b.from, "Opening balance", null, null, b.account!.name, null, b.account!.currency, null, null, num(b.opening), null] as Cell[]]
        : []),
      ...b.rows.map((r): Cell[] => {
        const a = Number(r.amount);
        return [
          day(r.on),
          CASH_KIND[r.kind] ?? r.kind,
          r.what,
          r.party?.name ?? null,
          r.account?.name ?? null,
          r.reference,
          r.currency,
          a > 0 ? a : null,
          a < 0 ? -a : null,
          ...(balance ? [num(r.balance)] : []),
          r.voided ? "Voided" : null,
        ];
      }),
    ],
    foot:
      b.totals.length === 1
        ? [
            "Total",
            null,
            null,
            null,
            null,
            null,
            b.totals[0]!.currency,
            num(b.totals[0]!.in),
            num(b.totals[0]!.out),
            ...(balance ? [num(b.closing)] : []),
            null,
          ]
        : undefined,
  };
}

async function expenses(q: Q): Promise<SheetSpec> {
  const query = { from: q.from, to: q.to, kind: q.kind, customerId: q.customer, inquiryId: q.inquiry, category: q.category };
  const rows: ExpenseList["rows"] = [];
  let first: ExpenseList | null = null;
  for (let page = 1; page <= 100; page++) {
    const r = await api.get<ExpenseList>("/expenses", { ...query, page: String(page), pageSize: "100" });
    first ??= r;
    rows.push(...r.rows);
    if (rows.length >= r.listed || r.rows.length === 0) break;
  }
  const main = first?.currency ?? "";
  return {
    name: `Expenses ${q.from ?? ""} to ${q.to ?? ""}`.trim(),
    title: "Expenses",
    columns: [
      text("Date", 12),
      text("Category", 18),
      text("Description", 36),
      text("Customer", 24),
      text("Inquiry", 14),
      text("Order", 14),
      text("Supplier", 22),
      text("Paid by"),
      text("Account", 18),
      text("Currency", 9),
      money("Amount"),
      money(`In ${main}`),
      text("Reference", 16),
      text("Note", 30),
      text("Voided", 8),
    ],
    rows: rows.map((e): Cell[] => [
      day(e.spentOn),
      EXPENSE_CATEGORY_LABEL[e.category],
      e.description,
      e.customer?.name ?? null,
      e.deal?.refNo ?? null,
      e.order?.refNo ?? null,
      e.supplier?.name ?? null,
      e.paidBy?.name ?? null,
      e.account?.name ?? null,
      e.currency,
      num(e.amount),
      num(e.inMain),
      e.reference,
      e.note,
      e.voided ? "Voided" : null,
    ]),
    foot: ["Total", null, null, null, null, null, null, null, null, null, null, num(first?.total), null, null, null],
  };
}

async function audit(q: Q): Promise<SheetSpec> {
  const rows = (await allPages<AuditRow>("/audit", { entityType: q.type, userId: q.person, q: q.q?.trim() || undefined })).slice(0, 10_000);
  return {
    name: `Activity log ${stamp()}`,
    title: "Activity log",
    columns: [text("When", 17), text("Who", 18), text("Action", 12), text("What", 14), text("Summary", 70)],
    rows: rows.map((r): Cell[] => [when(r.createdAt), r.userName, r.action, r.entityType, r.summary]),
  };
}

/** The Insights report: one tab per table. */
async function report(q: Q): Promise<SheetSpec[]> {
  const r = await api.get<ReportView>("/reports", { from: q.from, to: q.to, staff: q.staff });
  const p = r.profit;
  const name = `Report ${r.range.from} to ${r.range.to}`;
  const cur = r.currency;
  const profitRows = (group: string, rows: ReportView["profit"]["byCustomer"]) =>
    rows.map((x): Cell[] => [
      group,
      x.key,
      x.orders,
      num(x.revenue),
      num(x.uncostedRevenue),
      num(x.cost),
      num(x.profit),
      x.marginPercent,
      x.coveragePercent,
    ]);
  return [
    {
      name,
      title: "Funnel",
      columns: [count("Received"), count("Quoted"), count("Won"), count("Lost"), count("Win rate %"), money(`Won value ${cur}`)],
      rows: [[r.funnel.received, r.funnel.quoted, r.funnel.won, r.funnel.lost, r.funnel.winRatePercent, num(r.wonValue)]],
    },
    {
      name,
      title: "Lost reasons",
      columns: [text("Reason", 28), count("Inquiries")],
      rows: r.lostReasons.map((x) => [x.label, x.count]),
    },
    {
      name,
      title: "By channel",
      columns: [text("Channel", 16), count("Inquiries")],
      rows: r.byChannel.map((x) => [CHANNEL_LABEL[x.key] ?? x.key, x.count]),
    },
    { name, title: "By category", columns: [text("Category", 24), count("Inquiries")], rows: r.byCategory.map((x) => [x.key, x.count]) },
    {
      name,
      title: "Win rate by person",
      columns: [text("Person", 20), count("Won"), count("Lost"), count("Win rate %")],
      rows: r.people.map((x) => [x.person, x.won, x.lost, x.winRatePercent]),
    },
    {
      name,
      title: "Profit",
      columns: [
        text("Group", 12),
        text("Name", 28),
        count("Orders"),
        money(`Sales ${cur}`),
        money(`Not costed ${cur}`),
        money(`Cost ${cur}`),
        money(`Profit ${cur}`),
        count("Margin %"),
        count("Costed %"),
      ],
      rows: [
        [
          "Total",
          null,
          p.total.orders,
          num(p.total.revenue),
          num(p.total.uncostedRevenue),
          num(p.total.cost),
          num(p.total.profit),
          p.total.marginPercent,
          p.total.coveragePercent,
        ],
        ...profitRows("Customer", p.byCustomer),
        ...profitRows("Category", p.byCategory),
        ...profitRows("Person", p.byPerson),
      ],
    },
    {
      name,
      title: "Last 12 months",
      columns: [text("Month", 10), count("Received"), count("Won")],
      rows: r.trend.map((x) => [x.month, x.received, x.won]),
    },
  ];
}

/**
 * A quotation as the printed one: the customer's copy has the items and each
 * option's total; ?copy=internal adds unit prices, amounts and (for people who
 * may see them) landed costs and margin.
 */
async function quotation(q: Q): Promise<SheetSpec> {
  if (!UUID.test(q.id ?? "")) throw new ExportNotFound();
  const r = await api.get<RevisionDoc>(`/revisions/${q.id}`);
  const internal = q.copy === "internal";
  const c = r.currency;
  const options = r.options.some((o) => o.status === "accepted") ? r.options.filter((o) => o.status === "accepted") : r.options;
  const single = options.length === 1;
  const costs = internal && options.some((o) => o.lines.some((l) => l.unitCost != null));
  const columns: SheetCol[] = [
    text("No.", 7),
    text("Description", 48),
    text("Model", 16),
    { header: "Quantity", kind: "number", width: 10 },
    text("Unit", 9),
    ...(internal
      ? [...(costs ? [money(`Unit cost ${c}`), count("Margin %")] : []), money(`Unit price ${c}`), money(`Amount ${c}`)]
      : [money(`Total ${c}`)]),
  ];
  const width = columns.length;
  const pad = (cells: Cell[]): Cell[] => [...cells, ...Array<Cell>(Math.max(0, width - cells.length)).fill(null)];
  const sum = (label: string, value: string): Cell[] =>
    pad([null, label, ...Array<Cell>(width - 3).fill(null), num(value)]).slice(0, width);
  const rows: Cell[][] = [];
  for (const o of options) {
    if (!single)
      rows.push(
        pad([
          null,
          `OPTION ${o.letter}${o.leadTime ? ` — delivery ${o.leadTime}` : ""}${internal && o.supplier ? ` (${o.supplier.name})` : ""}`,
        ]),
      );
    const extra = o.costing?.extraCostMinor ?? 0;
    const landed =
      internal && extra
        ? landedUnitCosts(
            o.lines.map((l) => ({ unitCostMinor: l.unitCost == null ? null : toMinor(l.unitCost), quantity: l.quantity })),
            extra,
          )
        : null;
    o.lines.forEach((l, i) => {
      const cost = landed?.[i] != null ? fromMinor(landed[i]!) : l.unitCost;
      const margin =
        cost != null && Number(l.unitPrice) ? Math.round(((Number(l.unitPrice) - Number(cost)) / Number(l.unitPrice)) * 1000) / 10 : null;
      rows.push([
        l.no,
        l.description,
        l.model,
        num(l.quantity),
        l.unit,
        ...(internal ? [...(costs ? [num(cost), margin] : []), num(l.unitPrice), num(l.lineTotal)] : []),
      ]);
    });
    if (internal || Number(o.discount)) {
      rows.push(sum(single ? "Subtotal" : `Option ${o.letter} subtotal`, o.subtotal));
      if (Number(o.discount)) rows.push(sum("Discount", String(-Number(o.discount))));
    }
    rows.push(
      sum(`${single ? "" : `Option ${o.letter} `}Total ${r.incoterm}${r.incotermPlace ? ` ${r.incotermPlace}` : ""} (${c})`, o.total),
    );
  }
  const no = `${r.quotation.refNo}-R${r.number}`;
  return { name: `Quotation ${no}${internal ? " (internal)" : ""}`, title: `Quotation ${no}`, columns, rows };
}

/**
 * The inquiry's items as a list to send to suppliers: no customer name, no
 * target prices, with columns for the supplier to fill in.
 */
async function supplierList(q: Q): Promise<SheetSpec> {
  if (!UUID.test(q.id ?? "")) throw new ExportNotFound();
  const d = await api.get<DealDetail>(`/inquiries/${q.id}`);
  return {
    name: `${d.refNo} list for suppliers`,
    title: d.refNo,
    columns: [
      text("No.", 7),
      text("Item", 52),
      text("Model", 18),
      { header: "Quantity", kind: "number", width: 10 },
      text("Unit", 9),
      money("Your unit price"),
      money("Your total"),
      text("Lead time", 14),
      text("Note", 28),
    ],
    rows: d.items.map((i) => [i.no, i.description, i.model, num(i.quantity), i.unit, null, null, null, null]),
  };
}

/** Purchase orders (Purchasing › Purchase orders): every one, with what it costs and where it stands. */
async function purchaseOrders(q: Q): Promise<SheetSpec> {
  type Row = { po: { number: string } | null; status: string; supplier: { name: string }; order: { refNo: string }; customer: { name: string }; currency: string; owed: string; paid: string; toPay: string; readyOn: string | null; orderedOn: string | null; supplierRef: string | null };
  // What the list shows: its tab, search, supplier and ready filters (every one without them).
  const rows = await allPages<Row>("/operations/purchase-orders/page", { status: q.status ?? "all", q: q.q, supplier: q.supplier, ready: q.ready });
  return {
    name: `Purchase orders ${stamp()}`,
    title: "Purchase orders",
    columns: [text("Purchase order", 16), text("Supplier", 30), text("Sales order", 16), text("Customer", 28), text("Currency", 9), money("Total"), money("Paid"), money("To pay"), text("Ready"), text("Sent"), text("Their no.", 16), text("Status", 16)],
    rows: rows.map((r): Cell[] => [
      r.po?.number ?? null,
      r.supplier.name,
      r.order.refNo,
      r.customer.name,
      r.currency,
      Number(r.owed),
      Number(r.paid),
      Number(r.toPay),
      day(r.readyOn),
      day(r.orderedOn),
      r.supplierRef,
      PURCHASE_ORDER_STATUS[r.status as keyof typeof PURCHASE_ORDER_STATUS]?.label ?? r.status.replace(/_/g, " "),
    ]),
  };
}

/** Payments (Finance › Payments): what the list shows, with its period, tab, method, account and search, and each one's number. */
async function payments(q: Q): Promise<SheetSpec> {
  const rows = await allPages<PaymentRow>("/treasury/payments", {
    from: q.from,
    to: q.to,
    dir: q.dir,
    status: q.status,
    kind: q.kind,
    q: q.q,
    order: q.order,
    party: q.party,
    account: q.account,
    method: q.method,
  });
  return {
    name: `Payments ${stamp()}`,
    title: "Payments",
    columns: [
      text("Number", 16),
      text("Date", 12),
      text("In or out", 10),
      text("What", 36),
      text("Party", 26),
      text("For", 22),
      text("Account", 18),
      text("Method", 16),
      text("Reference", 16),
      text("Currency", 9),
      money("Amount"),
      text("Status", 14),
      text("Recorded by", 14),
    ],
    rows: rows.map((r): Cell[] => [
      r.number,
      day(r.on),
      r.direction === "in" ? "In" : r.direction === "out" ? "Out" : "Transfer",
      r.what,
      r.party?.label ?? null,
      r.for.map((f) => f.label).join(", ") || null,
      r.account,
      r.method,
      r.reference,
      r.currency,
      num(r.amount),
      PAYMENT_STATUS_LABEL[r.status] ?? r.status,
      r.by,
    ]),
  };
}

export const EXPORTS = {
  "purchase-orders": purchaseOrders,
  inquiries: deals,
  orders,
  customers,
  suppliers,
  /** The same, from a link of before step C of the rename. */
  factories: suppliers,
  receivables,
  payables,
  "cash-book": cashBook,
  payments,
  expenses,
  audit,
  report,
  insights: insightsSheets,
  quotation,
  "supplier-list": supplierList,
  /** The same, from a link of before step C of the rename. */
  "factory-list": supplierList,
  ledger,
  "ledger-party": ledgerParty,
} satisfies Record<string, (q: Q) => Promise<SheetSpec | SheetSpec[]>>;

export type ExportKind = keyof typeof EXPORTS;
