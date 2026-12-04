import { randomUUID } from "node:crypto";
import { Global, Injectable, Logger, Module } from "@nestjs/common";
import { decimalToMinor, fromDbDate, nextCount, toDbDate, type Prisma } from "@kebo/database";
import { fromMinor, type Minor } from "@kebo/money";
import { parseLedgerAccount, readSettings, type LedgerSource } from "@kebo/shared";
import { type ISODate } from "@kebo/utils";
import { PrismaService, type Tx } from "../../database/prisma.service";
import { LimitsService } from "../../common/company/limits.service";
import { Clock } from "../../common/time/clock.service";
import { CompanyContext } from "../../common/company/company-context";
import {
  baseOf,
  type DocPlan,
  type Line,
  type Part,
  type RuleCtx,
} from "./rules";
import { type Db, type LedgerRef, type PostOptions, type PostResult, type Existing, type NewRow, type Posting, key, primary, SOURCE_ORDER, type Touched } from "./posting-rows";
import { PostingPlans } from "./posting-plans.service";
export { type LedgerRef, type PostOptions, type PostResult } from "./posting-rows";

/**
 * Posts documents to the ledger: works out the rows each document should have now (rules.ts), compares them
 * with what is posted for it, and writes only the difference — reversal rows and new rows (or, for an order and
 * a supplier's part, the difference), with the person's reason. Calling it again changes nothing, so every write
 * path calls it on every save, inside its own transaction. Afterwards the exchange differences of the orders and
 * supplier parts touched, and the opening balances of the accounts touched, follow.
 *
 * One company's postings never run at once (a transaction-level advisory lock), so two saves never post the same
 * document twice.
 */
@Injectable()
export class LedgerPosting {
  private readonly log = new Logger("Ledger");

  constructor(
    private readonly prisma: PrismaService,
    private readonly limits: LimitsService,
    private readonly clock: Clock,
    private readonly planner: PostingPlans,
  ) {}

  /** The main currency, Settings' rates and whether expenses are on, read inside the transaction. */
  async ctx(db: Db): Promise<RuleCtx> {
    const rows = await db.setting.findMany({ select: { key: true, value: true } });
    const s = readSettings(Object.fromEntries(rows.map((r) => [r.key, r.value])));
    return { main: s.sales.currency, rates: s.sales.exchangeRates, expensesOn: await this.limits.allows("expenses") };
  }

  /** Post these documents now, inside the caller's transaction. */
  async post(tx: Tx, refs: LedgerRef[], opts: PostOptions): Promise<PostResult> {
    const result: PostResult = { postings: 0, rows: 0, posted: 0, corrected: 0, reversed: 0 };
    if (!refs.length) return result;
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`ledger:${CompanyContext.require().id}`}))`;
    const ctx = await this.ctx(tx);
    const expanded = await this.expand(tx, refs);
    // In date order (a rebuild numbers the postings as they happened), the order before what it is owed and paid.
    const dayOf = (p: DocPlan) => p.parts[0]?.date ?? p.voided?.on ?? "9999-12-31";
    const plans = (await this.planner.plans(tx, expanded, ctx)).sort((a, b) =>
      dayOf(a) !== dayOf(b) ? (dayOf(a) < dayOf(b) ? -1 : 1) : SOURCE_ORDER[a.sourceType] - SOURCE_ORDER[b.sourceType],
    );
    const touched = await this.apply(tx, plans, opts, ctx, result);
    // The exchange differences of what was touched, then the opening balances of the accounts touched.
    const fx = await this.planner.fxPlans(tx, touched, ctx);
    await this.apply(tx, fx, opts, ctx, result);
    const accounts = new Set([...touched.accounts, ...expanded.filter((r) => r.type === "account").map((r) => r.id)]);
    await this.apply(tx, await this.planner.openingPlans(tx, [...accounts], ctx), opts, ctx, result);
    return result;
  }

  /* ---------------------------------------------------------------- which documents */

  /** "Everything on an order" as the documents it is; duplicates removed. */
  private async expand(tx: Tx, refs: LedgerRef[]): Promise<{ type: LedgerSource; id: string }[]> {
    const out = new Map<string, { type: LedgerSource; id: string }>();
    const add = (type: LedgerSource, id: string) => out.set(`${type}:${id}`, { type, id });
    const orders = [...new Set(refs.filter((r) => r.type === "order_all" || r.type === "order").map((r) => r.id))];
    for (const r of refs) if (r.type !== "order_all") add(r.type, r.id);
    if (orders.length) {
      const all = refs.filter((r) => r.type === "order_all").map((r) => r.id);
      // An order's supplier parts go with it: the suppliers of its lines, and any posted before (removed since).
      const [lines, posted] = await Promise.all([
        tx.orderLine.findMany({
          where: { orderId: { in: orders }, supplierId: { not: null } },
          select: { orderId: true, supplierId: true },
          distinct: ["orderId", "supplierId"],
        }),
        tx.$queryRaw<{ sourceId: string }[]>`
          select distinct source_id as "sourceId" from ledger_entries
           where source_type = 'purchase_order' and split_part(source_id, ':', 1) = any(${orders}::text[])`,
      ]);
      for (const id of orders) add("order", id);
      for (const l of lines) add("purchase_order", `${l.orderId}:${l.supplierId}`);
      for (const p of posted) add("purchase_order", p.sourceId);
      if (all.length) {
        const [parts, expenses] = await Promise.all([
          tx.allocation.findMany({
            where: { OR: [{ orderId: { in: all } }, { purchaseOrderId: { in: all } }] },
            select: { id: true, movementId: true },
          }),
          tx.expense.findMany({ where: { orderId: { in: all } }, select: { id: true } }),
        ]);
        for (const p of parts) {
          add("movement", p.movementId);
          add("allocation", p.id);
        }
        for (const e of expenses) add("expense", e.id);
      }
    }
    return [...out.values()];
  }

  /* ---------------------------------------------------------------- comparing and writing */

  private async existing(tx: Tx, plans: DocPlan[]): Promise<Map<string, Existing[]>> {
    const out = new Map<string, Existing[]>();
    if (!plans.length) return out;
    const byType = new Map<string, string[]>();
    for (const p of plans) byType.set(p.sourceType, [...(byType.get(p.sourceType) ?? []), p.sourceId]);
    const rows = await tx.ledgerEntry.findMany({
      where: { OR: [...byType.entries()].map(([sourceType, ids]) => ({ sourceType, sourceId: { in: ids } })) },
      orderBy: [{ entryNo: "asc" }, { line: "asc" }],
    });
    for (const r of rows) {
      const k = `${r.sourceType}:${r.sourceId}`;
      out.set(k, [
        ...(out.get(k) ?? []),
        {
          id: r.id,
          sourceType: r.sourceType,
          sourceId: r.sourceId,
          part: r.part,
          date: fromDbDate(r.date),
          ref: r.ref,
          account: r.account,
          currency: r.currency,
          rate: r.rate?.toString() ?? null,
          orderId: r.orderId,
          customerId: r.customerId,
          supplierId: r.supplierId,
          userId: r.userId,
          moneyAccountId: r.moneyAccountId,
          debit: decimalToMinor(r.debit),
          credit: decimalToMinor(r.credit),
          debitBase: decimalToMinor(r.debitBase),
          creditBase: decimalToMinor(r.creditBase),
          reversesId: r.reversesId,
        },
      ]);
    }
    return out;
  }

  /** Make the posted rows of each document what its plan says; returns the orders, supplier parts and accounts touched. */
  private async apply(tx: Tx, plans: DocPlan[], opts: PostOptions, ctx: RuleCtx, result: PostResult): Promise<Touched> {
    const touched: Touched = { orders: new Set(), supplierParts: new Set(), accounts: new Set() };
    if (!plans.length) return touched;
    const existing = await this.existing(tx, plans);
    const today = this.clock.today();
    const reason = opts.reason?.trim().slice(0, 500) || null;
    const postings: Posting[] = [];
    const note = (rows: { account: string; orderId?: string | null; currency: string; moneyAccountId?: string | null }[]) => {
      for (const r of rows) {
        const a = parseLedgerAccount(r.account);
        if (a.kind === "customer" && r.orderId) touched.orders.add(r.orderId);
        if (a.kind === "supplier" && r.orderId && a.id) touched.supplierParts.add(`${r.orderId}:${a.id}:${r.currency}`);
        if (r.moneyAccountId) touched.accounts.add(r.moneyAccountId);
      }
    };

    for (const plan of plans) {
      const rows = existing.get(`${plan.sourceType}:${plan.sourceId}`) ?? [];
      note(rows);
      for (const p of plan.parts) note(p.lines.map((l) => ({ ...l, orderId: l.orderId ?? p.dims.orderId })));
      // The number a document without one gets: the one it was first posted with, else the next.
      if (plan.allocRef) {
        const kept =
          rows.find((r) => r.ref)?.ref ??
          (plan.parts.some((p) => !p.ref) ? await this.allocate(tx, plan.allocRef.prefix, plan.allocRef.year) : "");
        for (const p of plan.parts) if (!p.ref) p.ref = kept;
      }
      const reversed = new Set(rows.flatMap((r) => (r.reversesId ? [r.reversesId] : [])));
      const names = [...new Set([...plan.parts.map((p) => p.part), ...rows.map((r) => r.part)])];
      let changed: "posted" | "corrected" | "reversed" | null = null;
      for (const name of names) {
        const partRows = rows.filter((r) => r.part === name);
        const live = partRows.filter((r) => !r.reversesId && !reversed.has(r.id));
        const want = plan.parts.find((p) => p.part === name) ?? null;
        const src = { sourceType: plan.sourceType, sourceId: plan.sourceId };
        if (plan.voided) {
          if (live.length) {
            postings.push({ ...src, rows: this.reversal(live, plan.voided.on, plan.voided.reason ?? reason, "Removed") });
            changed = "reversed";
          } else if (!partRows.length && want) {
            // Removed before the ledger saw it (a rebuild): posted as it was, then reversed on the day it was removed.
            const first = this.rows(want, ctx);
            postings.push({ ...src, rows: first });
            postings.push({ ...src, rows: this.reversal(first, plan.voided.on, plan.voided.reason, "Removed") });
            changed = "reversed";
          }
          continue;
        }
        if (!live.length) {
          if (want) {
            postings.push({ ...src, rows: this.rows(want, ctx) });
            changed ??= "posted";
          }
          continue;
        }
        if (plan.mode === "full") {
          if (want && this.same(plan, live, want)) continue;
          postings.push({ ...src, rows: this.reversal(live, today, reason, want ? "Changed" : "Removed") });
          if (want) postings.push({ ...src, rows: this.rows(want, ctx) });
          changed = want ? "corrected" : "reversed";
          continue;
        }
        // delta: post the difference, key by key.
        if (!want) {
          postings.push({ ...src, rows: this.reversal(live, today, reason, "Removed") });
          changed = "reversed";
          continue;
        }
        const diff = this.difference(plan, partRows, want);
        if (!diff.length) continue;
        postings.push({
          ...src,
          rows: this.rows({ ...want, date: today, type: "correction", memo: `Changed: ${want.memo}`, lines: diff }, ctx, reason),
        });
        changed = "corrected";
      }
      if (changed) result[changed] += 1;
    }
    await this.write(tx, postings, opts.userId);
    result.postings += postings.length;
    result.rows += postings.reduce((t, p) => t + p.rows.length, 0);
    for (const p of postings) note(p.rows);
    return touched;
  }

  /** Whether the live rows are exactly what the part would post (the lines that count, their amounts and day). */
  private same(plan: DocPlan, live: Existing[], want: Part) {
    const sig = (
      r: { account: string; currency: string; side: string; minor: Minor; base: Minor; date: string } & Parameters<typeof key>[0],
    ) => `${key(r)}|${r.side}|${r.minor}${plan.compareBase ? `|${r.base}` : `|${r.date}`}`;
    const a = live
      .filter((r) => primary(plan.sourceType, r.account))
      .map((r) =>
        sig({ ...r, side: r.debit || r.debitBase ? "debit" : "credit", minor: r.debit || r.credit, base: r.debitBase || r.creditBase }),
      )
      .sort();
    const wanted = this.rows(want, null);
    const b = wanted
      .filter((r) => primary(plan.sourceType, r.account))
      .map((r) =>
        sig({ ...r, side: r.debit || r.debitBase ? "debit" : "credit", minor: r.debit || r.credit, base: r.debitBase || r.creditBase }),
      )
      .sort();
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }

  /** What the part's lines come to less what is posted, per account and record (non-zero only), as lines. */
  private difference(plan: DocPlan, posted: Existing[], want: Part): Line[] {
    const net = new Map<string, { minor: Minor; line: Omit<Line, "side" | "minor"> }>();
    for (const r of posted) {
      if (!primary(plan.sourceType, r.account)) continue;
      const k = key(r);
      const cur = net.get(k) ?? {
        minor: 0,
        line: {
          account: r.account,
          currency: r.currency,
          rate: r.rate,
          orderId: r.orderId,
          customerId: r.customerId,
          supplierId: r.supplierId,
          userId: r.userId,
          moneyAccountId: r.moneyAccountId,
        },
      };
      cur.minor -= r.debit - r.credit;
      net.set(k, cur);
    }
    for (const l of want.lines) {
      const full = {
        ...l,
        orderId: l.orderId ?? want.dims.orderId,
        customerId: l.customerId ?? want.dims.customerId,
        supplierId: l.supplierId ?? want.dims.supplierId,
        userId: l.userId ?? want.dims.userId,
      };
      const k = key(full);
      const cur = net.get(k) ?? { minor: 0, line: { ...full } };
      cur.line = { ...cur.line, rate: l.rate };
      cur.minor += l.side === "debit" ? l.minor : -l.minor;
      net.set(k, cur);
    }
    return [...net.values()]
      .filter((v) => v.minor !== 0)
      .map((v) => ({ ...v.line, side: v.minor > 0 ? "debit" : "credit", minor: Math.abs(v.minor) }) as Line);
  }

  /** A part's rows: each line's main amount, the one that takes the rest, and an exchange difference when they still differ. */
  private rows(p: Part, ctx: RuleCtx | null, reason: string | null = null): NewRow[] {
    const lines = p.lines.filter((l) => l.minor > 0 || (l.baseMinor ?? 0) > 0);
    const bases = lines.map((l) => (l.takesRest ? 0 : baseOf(l)));
    const rest = lines.findIndex((l) => l.takesRest);
    if (rest >= 0) {
      const sum = (side: string) => lines.reduce((t, l, i) => t + (i !== rest && l.side === side ? bases[i]! : 0), 0);
      const other = lines[rest]!.side === "debit" ? "credit" : "debit";
      bases[rest] = Math.max(sum(other) - sum(lines[rest]!.side), 0);
    }
    // A line whose value is the rest and whose rate is not known: the rate it was converted at.
    const rateOf = (l: Line, i: number) =>
      l.rate === null || l.rate === undefined
        ? l.takesRest && bases[i]! > 0 && l.minor > 0
          ? String(Math.round((l.minor / bases[i]!) * 1e14) / 1e14)
          : null
        : String(l.rate);
    const out: NewRow[] = lines.map((l, i) => ({
      id: randomUUID(),
      part: p.part,
      date: p.date,
      ref: p.ref,
      type: p.type,
      account: l.account,
      currency: l.currency,
      rate: rateOf(l, i),
      orderId: l.orderId ?? p.dims.orderId,
      customerId: l.customerId ?? p.dims.customerId,
      supplierId: l.supplierId ?? p.dims.supplierId,
      userId: l.userId ?? p.dims.userId,
      moneyAccountId: l.moneyAccountId ?? null,
      debit: l.side === "debit" ? l.minor : 0,
      credit: l.side === "credit" ? l.minor : 0,
      debitBase: l.side === "debit" ? bases[i]! : 0,
      creditBase: l.side === "credit" ? bases[i]! : 0,
      memo: (l.memo ?? p.memo).slice(0, 300),
      reversesId: null,
      reason,
    }));
    const gap = out.reduce((t, r) => t + r.debitBase - r.creditBase, 0);
    if (gap !== 0 && ctx)
      out.push({
        ...out[0]!,
        id: randomUUID(),
        account: "fx_diff",
        currency: ctx.main,
        rate: "1",
        moneyAccountId: null,
        debit: gap < 0 ? -gap : 0,
        credit: gap > 0 ? gap : 0,
        debitBase: gap < 0 ? -gap : 0,
        creditBase: gap > 0 ? gap : 0,
        memo: `Exchange difference: ${p.memo}`.slice(0, 300),
      });
    return out;
  }

  /** Rows that undo these, one for one (sides swapped, in both currencies), on a day, with a reason. */
  private reversal(rows: (Existing | NewRow)[], on: ISODate, reason: string | null, what: "Removed" | "Changed"): NewRow[] {
    return rows.map((r) => ({
      id: randomUUID(),
      part: r.part,
      date: on,
      ref: r.ref,
      type: "correction",
      account: r.account,
      currency: r.currency,
      rate: r.rate,
      orderId: r.orderId,
      customerId: r.customerId,
      supplierId: r.supplierId,
      userId: r.userId,
      moneyAccountId: r.moneyAccountId,
      debit: r.credit,
      credit: r.debit,
      debitBase: r.creditBase,
      creditBase: r.debitBase,
      memo: `${what}: reverses ${r.ref}`.slice(0, 300),
      reversesId: r.id,
      reason: reason?.slice(0, 500) ?? null,
    }));
  }

  /** The next number of a document that has none (EX-2026-0001), from the company's counters. */
  private async allocate(tx: Tx, prefix: string, year: number) {
    return `${prefix}-${year}-${String(await nextCount(tx, `ledger-${prefix}-${year}`)).padStart(4, "0")}`;
  }

  private async write(tx: Tx, postings: Posting[], userId: string | null) {
    const list = postings.filter((p) => p.rows.length);
    if (!list.length) return;
    let entryNo = (await nextCount(tx, "ledger-entry", list.length)) - list.length;
    const data: Prisma.LedgerEntryCreateManyInput[] = [];
    for (const p of list) {
      entryNo += 1;
      const groupId = randomUUID();
      for (const [line, r] of p.rows.entries())
        data.push({
          id: r.id,
          entryNo,
          groupId,
          line,
          date: toDbDate(r.date),
          type: r.type,
          sourceType: p.sourceType,
          sourceId: p.sourceId,
          part: r.part,
          ref: r.ref.slice(0, 60),
          orderId: r.orderId,
          customerId: r.customerId,
          supplierId: r.supplierId,
          userId: r.userId,
          moneyAccountId: r.moneyAccountId,
          account: r.account,
          debit: fromMinor(r.debit),
          credit: fromMinor(r.credit),
          currency: r.currency,
          rate: r.rate,
          debitBase: fromMinor(r.debitBase),
          creditBase: fromMinor(r.creditBase),
          memo: r.memo,
          reversesId: r.reversesId,
          reason: r.reason,
          createdById: userId,
        });
    }
    await tx.ledgerEntry.createMany({ data });
  }

  /* ---------------------------------------------------------------- every record */

  /** Every document of the company, in date order (the rebuild posts them in this order). */
  async allRefs(db: Db): Promise<LedgerRef[]> {
    const rows = await db.$queryRaw<{ type: LedgerSource; id: string; day: Date }[]>`
      select 'order' as type, id::text, ordered_on as day from orders
      union all select 'purchase_order', o.id::text || ':' || l.supplier_id::text, min(o.ordered_on) from orders o join order_lines l on l.order_id = o.id where l.supplier_id is not null group by 1, 2
      union all select 'movement', id::text, value_date from money_movements
      union all select 'allocation', a.id::text, a."on" from allocations a join money_movements m on m.id = a.movement_id
       where a.later or (a.voided_at is not null and m.voided_at is null)
      union all select 'expense', id::text, spent_on from expenses
      union all select 'account', id::text, opening_on from money_accounts`;
    return rows
      .map((r) => ({ ...r, day: fromDbDate(r.day) }))
      .sort((a, b) =>
        a.day !== b.day ? (a.day < b.day ? -1 : 1) : SOURCE_ORDER[a.type] - SOURCE_ORDER[b.type] || a.id.localeCompare(b.id),
      )
      .map((r) => ({ type: r.type, id: r.id }));
  }

  /**
   * Post every record of the current company that is not posted as it stands (in date order, a batch per
   * transaction): the first time, every record; after that, only what differs. `dryRun`: all of it in one
   * transaction, rolled back, to see what it would write.
   */
  async syncAll(opts: { dryRun?: boolean; batch?: number } = {}): Promise<PostResult & { documents: number }> {
    const refs = await this.allRefs(this.prisma.db);
    const total: PostResult & { documents: number } = {
      postings: 0,
      rows: 0,
      posted: 0,
      corrected: 0,
      reversed: 0,
      documents: refs.length,
    };
    const add = (r: PostResult) => {
      for (const k of ["postings", "rows", "posted", "corrected", "reversed"] as const) total[k] += r[k];
    };
    // Batches in date order; an account's opening balance on its own, once what came before it is posted.
    const size = opts.batch ?? 150;
    const batches: LedgerRef[][] = [];
    let batch: LedgerRef[] = [];
    for (const r of refs) {
      if (r.type === "account" || batch.length >= size) {
        if (batch.length) batches.push(batch);
        batch = [];
      }
      if (r.type === "account") batches.push([r]);
      else batch.push(r);
    }
    if (batch.length) batches.push(batch);
    if (opts.dryRun) {
      const rollback = new Error("dry run");
      await this.prisma.db
        .$transaction(
          async (tx) => {
            for (const b of batches) add(await this.post(tx as Tx, b, { userId: null }));
            throw rollback;
          },
          { timeout: 30 * 60_000, maxWait: 60_000 },
        )
        .catch((e) => {
          if (e !== rollback) throw e;
        });
      return total;
    }
    for (const b of batches)
      add(
        await this.prisma.db.$transaction(async (tx) => this.post(tx as Tx, b, { userId: null }), { timeout: 5 * 60_000, maxWait: 60_000 }),
      );
    await this.prisma.db
      .$executeRaw`insert into ledger_state (built_at) values (now()) on conflict (company_id) do update set built_at = coalesce(ledger_state.built_at, excluded.built_at)`;
    if (total.postings)
      this.log.log(
        `${CompanyContext.require().slug}: posted ${total.posted} document(s), corrected ${total.corrected}, reversed ${total.reversed} (${total.rows} rows)`,
      );
    return total;
  }

  /** Whether the current company's ledger was posted from its records. */
  async built(): Promise<boolean> {
    return !!(await this.prisma.db.ledgerState.findFirst({ where: { builtAt: { not: null } }, select: { companyId: true } }));
  }

  private building = new Map<string, Promise<unknown>>();

  /** Posted from its records, if it never was (first use, a restore, a demo's sample data): once at a time per company. */
  async ensureBuilt(): Promise<void> {
    if (await this.built()) return;
    const company = CompanyContext.require().id;
    let p = this.building.get(company);
    if (!p) {
      p = this.syncAll().finally(() => this.building.delete(company));
      this.building.set(company, p);
    }
    await p;
  }

  /**
   * Start over (the CLI only): every row of the company removed — the one place that may (kebo.ledger_rewrite) —
   * and its numbers reset, then everything posted again.
   */
  async reset(): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`select pg_advisory_xact_lock(hashtext(${`ledger:${CompanyContext.require().id}`}))`;
      await tx.$executeRaw`set local kebo.ledger_rewrite = 'on'`;
      await tx.$executeRaw`delete from ledger_entries`;
      await tx.$executeRaw`delete from counters where key like 'ledger-%'`;
      await tx.$executeRaw`delete from ledger_state`;
    });
  }
}

@Global()
@Module({ providers: [LedgerPosting, PostingPlans], exports: [LedgerPosting] })
export class LedgerPostingModule {}
