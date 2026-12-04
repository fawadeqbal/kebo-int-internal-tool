import { Injectable } from "@nestjs/common";
import { nextCount, isCustomer, isSupplier } from "@kebo/database";
import {
  type LedgerPartyKind,
} from "@kebo/shared";
import { DomainError, NotFoundError, type ISODate } from "@kebo/utils";
import { PrismaService } from "../../database/prisma.service";
import { Clock, companyDay } from "../../common/time/clock.service";
import { companySnapshot, SettingsService } from "../settings/settings.service";
import { statementKey } from "./ledger-rows";
import { LedgerService } from "./ledger.service";

/** A party's statement for a year: read, and marked issued. */
@Injectable()
export class LedgerStatementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly ledger: LedgerService,
  ) {}

  /**
   * A party's statement of account between two days, in one currency, as a paper in Kebo's one document template
   * (KeboDoc): the balance before, every row with the balance after it, the balance at the end, and what is open.
   * Numbered per party and year (ST-C-2026-0003 for a customer, ST-F-… a supplier, ST-S-… a person) when issued
   * (issueStatement); a preview without a number says so.
   */
  async statement(kind: LedgerPartyKind, id: string, q: { from?: ISODate; to?: ISODate; currency?: string; no?: number }) {
    const p = await this.ledger.party(kind, id, { from: q.from, to: q.to, onlyOpen: false, removed: false });
    const s = await this.settings.get();
    const db = this.prisma.db;
    const withRows = p.currencies.filter((c) => Number(c.closing) !== 0 || p.rows.some((r) => r.currency === c.currency));
    const currency =
      q.currency && p.currencies.some((c) => c.currency === q.currency)
        ? q.currency
        : (withRows[0]?.currency ?? p.currencies[0]?.currency ?? s.sales.currency);
    const cur = p.currencies.find((c) => c.currency === currency) ?? { currency, opening: "0.00", closing: "0.00" };
    const details =
      kind === "customer"
        ? await db.party.findUnique({ where: { ...isCustomer, id }, select: { name: true, country: true, address: true, taxNo: true, regNo: true } })
        : kind === "supplier"
          ? await db.party.findUnique({ where: { ...isSupplier, id }, select: { name: true, address: true } })
          : await db.user.findUnique({ where: { id }, select: { name: true } });
    const letter = kind === "customer" ? "C" : kind === "supplier" ? "F" : "S";
    const year = Number(p.to.slice(0, 4));
    if (q.no && q.no > (await this.statementIssued(kind, id, year))) throw new DomainError(`Statement ${q.no} of ${year} was not issued.`);
    const number = q.no ? `ST-${letter}-${year}-${String(q.no).padStart(4, "0")}` : "Draft";
    const head =
      kind === "customer"
        ? { debit: "Invoiced", credit: "Paid", total: "Balance due", box: "Open items" }
        : kind === "supplier"
          ? { debit: "Paid / taken off", credit: "Ordered", total: "Closing balance · we owe you", box: "Next payments" }
          : { debit: "Repaid", credit: "Paid from own money", total: "Closing balance · we owe you", box: "Not repaid yet" };
    const cell = (v: string) => (Number(v) === 0 ? "" : { money: v, currency });
    const rows = p.rows
      .filter((r) => r.currency === currency)
      .map((r) => ({
        date: { date: r.date },
        // The document's own number when it has one (RC-, FP-, PO-, EX-…), then what it was.
        item: [/^(RC|FP|PO|EX|TR|CR)-/.test(r.ref) ? r.ref : null, r.memo].filter(Boolean).join(" · "),
        debit: cell(r.debit),
        credit: cell(r.credit),
        balance: { money: r.balance, currency },
      }));
    const ageing = p.ageing.buckets.flatMap((b) => b.items.filter((i) => i.currency === currency).map((i) => ({ ...i, bucket: b.label })));
    const bullets: (string | { label: string; value: string })[] = ageing
      .slice(0, 8)
      .map((i) => ({
        label: `${i.refNo ? `${i.refNo} · ` : ""}${i.label}${i.dueOn ? `, due ${companyDay(i.dueOn)}` : ""}:`,
        value: `${currency} ${Number(i.amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
      }));
    if (!bullets.length) bullets.push(kind === "customer" ? "Nothing is open." : "Nothing to pay.");
    bullets.push("Please check this statement and tell us of any difference within 7 days.");
    const doc = {
      kind: "statement" as const,
      title: "STATEMENT OF ACCOUNT",
      numberLabel: "Statement No.",
      number,
      date: this.clock.today(),
      company: { ...companySnapshot(s), stamp: null },
      party: {
        name: details?.name ?? p.party.name,
        country: details && "country" in details ? details.country : null,
        address: details && "address" in details ? details.address : null,
        taxNo: details && "taxNo" in details ? details.taxNo : null,
        regNo: details && "regNo" in details ? details.regNo : null,
      },
      meta: [
        { label: "Period", value: `${p.from} – ${p.to}` },
        { label: "Currency", value: currency },
      ],
      heading: null,
      columns: [
        { key: "date", label: "Date", width: 70 },
        { key: "item", label: "Details", wrap: true },
        { key: "debit", label: head.debit, width: 92, align: "right" as const },
        { key: "credit", label: head.credit, width: 92, align: "right" as const },
        { key: "balance", label: "Balance", width: 96, align: "right" as const },
      ],
      rows: [
        { date: { date: p.from }, item: "Opening balance", debit: "", credit: "", balance: { money: cur.opening, currency } },
        ...rows,
        {
          date: { date: p.to },
          item: kind === "customer" ? "Closing balance" : "Closing balance · we owe you",
          debit: "",
          credit: "",
          balance: { money: cur.closing, currency },
        },
      ],
      sums: [],
      total: { label: head.total, amount: cur.closing, currency },
      foot: null,
      boxTitle: head.box,
      bullets,
      bank: kind === "customer" ? s.company.bankDetails || null : null,
      signatures: null,
    };
    const amount = `${currency} ${Number(cur.closing).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
    return {
      doc,
      party: p.party,
      from: p.from,
      to: p.to,
      currency,
      currencies: p.currencies.map((c) => c.currency),
      issued: !!q.no,
      share: {
        fileName: `Statement ${number} ${p.party.name}`.replace(/[^\w.() -]+/g, "-"),
        message:
          kind === "customer"
            ? `Dear ${p.party.name}, please find your statement of account for ${p.from} – ${p.to} (${number}): balance due ${amount}. Please tell us of any difference within 7 days.`
            : kind === "supplier"
              ? `Dear ${p.party.name}, please find our statement of account for ${p.from} – ${p.to} (${number}): we owe you ${amount}. Please check it and tell us of any difference within 7 days.`
              : `${p.party.name}, your "to repay" statement for ${p.from} – ${p.to} (${number}): we owe you ${amount}.`,
      },
    };
  }

  /** Gives a statement its number: the next for the party in the year (ST-F-2026-0012). */
  async issueStatement(kind: LedgerPartyKind, id: string, year: number) {
    const exists =
      kind === "customer"
        ? await this.prisma.db.party.count({ where: { ...isCustomer, id } })
        : kind === "supplier"
          ? await this.prisma.db.party.count({ where: { ...isSupplier, id } })
          : await this.prisma.db.user.count({ where: { id } });
    if (!exists) throw new NotFoundError(kind === "customer" ? "Customer" : kind === "supplier" ? "Supplier" : "Person");
    const no = await nextCount(this.prisma.db, statementKey(kind, id, year));
    const letter = kind === "customer" ? "C" : kind === "supplier" ? "F" : "S";
    return { no, number: `ST-${letter}-${year}-${String(no).padStart(4, "0")}` };
  }

  /** The highest statement number given to a party in a year (a number asked for must have been given). */
  async statementIssued(kind: LedgerPartyKind, id: string, year: number) {
    const c = await this.prisma.db.counter.findFirst({
      where: { key: statementKey(kind, id, year) },
      select: { value: true },
    });
    return c?.value ?? 0;
  }
}
