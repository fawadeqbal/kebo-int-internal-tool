import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowDownToLine, ArrowUpFromLine, Banknote, Plus } from "lucide-react";
import { can, PAYMENT_STATUS_LABEL, type PaymentList, type PaymentRow } from "@kebo/shared";
import { Badge, buildHref, ButtonLink, Card, cn, DataRow, EmptyState, LinkTabs, PageHeader, Pager, PhoneList, PhoneRow, RefCode, StatRow, StatTile, StatusBadge, Table, Td, Th, THead, toPage, toPageSize, Notice, linkClass, Dash, Stack } from "@kebo/ui";
import { lastMonths } from "@kebo/utils";
import { ExportCsv } from "@/components/sheets/export-link";
import { api } from "@/lib/api";
import { date, money, companyToday, countOf } from "@/lib/format";
import { crumbsFor } from "@/lib/nav";
import { hasFeature, requireUser } from "@/lib/session";
import { UUID } from "@/lib/ids";
import { FilterCard } from "@/components/common/filter-card";
import { periodOf } from "@/components/common/period";
import { DUE, paymentsTabTarget } from "@/lib/old-addresses";
import { opensPayments, paymentHref } from "@/features/money/payments";
import { moneyTile } from "@/features/money/money-tile";
import { getSettings } from "@/lib/loaders";
import { dataOf, isFailed, part } from "@/lib/part";
import { CouldNotLoad } from "@/components/common/could-not-load";

export const metadata = { title: "Payments" };

type Search = { tab?: string; mine?: string; p?: string; dir?: string; status?: string; kind?: string; q?: string; order?: string; party?: string; account?: string; method?: string; page?: string; size?: string };
const STATUS_MEANING = { to_verify: "warn", sent_back: "bad", recorded: "ok", void: "neutral" } as const;
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** The row's status: money in reads "Received", a supplier payment "Paid", an expense "Expense", a transfer "Transfer". */
function statusOf(r: PaymentRow) {
  if (r.status !== "recorded") return <StatusBadge meaning={STATUS_MEANING[r.status]}>{PAYMENT_STATUS_LABEL[r.status]}</StatusBadge>;
  if (r.fromCredit) return <Badge>From credit</Badge>;
  if (r.kind === "expense") return <StatusBadge meaning="neutral">Expense</StatusBadge>;
  if (r.kind === "transfer") return <Badge dot className="bg-chart-4/12 text-chart-4">Transfer</Badge>;
  if (r.direction === "in") return <StatusBadge meaning="ok">Received</StatusBadge>;
  return <StatusBadge meaning="ok">Paid</StatusBadge>;
}

/**
 * Finance › Payments (design "money, simple", board MPayments): every amount that came in or went out, with
 * who recorded it. What is still owed either way is on "Receivables & payables"; this page is what happened.
 */
export default async function PaymentsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const me = await requireUser();
  const sp = await searchParams;
  // Its old tabs (Payment requests, To pay) are the two sides of "Receivables & payables".
  const old = paymentsTabTarget(sp);
  if (old) redirect(old);
  // People who see no payments used to land on the requests of their orders: that list is there too.
  if (!opensPayments(me)) redirect(DUE);
  const today = companyToday();
  const order = UUID.test(sp.order ?? "") ? sp.order : undefined;
  const party = UUID.test(sp.party ?? "") ? sp.party : undefined;
  const account = UUID.test(sp.account ?? "") ? sp.account : undefined;
  // Opened for one order or party: every date, unless a period is chosen.
  const allDates = (order || party) && !sp.p;
  const pr = periodOf(sp.p, today);
  const dir = sp.dir === "in" || sp.dir === "out" || sp.dir === "move" ? sp.dir : undefined;
  const status = sp.status === "to_verify" || sp.status === "void" ? sp.status : undefined;
  const kind = sp.kind === "expense" ? sp.kind : undefined;
  const q = sp.q?.trim() || undefined;
  const method = sp.method?.trim() || undefined;
  const page = toPage(sp.page);
  const main = (await getSettings()).sales.currency;
  const list = await api.get<PaymentList>("/treasury/payments", {
    from: allDates ? undefined : pr.from,
    to: allDates ? undefined : pr.to,
    dir,
    status,
    kind,
    q,
    order,
    party,
    account,
    method,
    page,
    pageSize: toPageSize(sp.size),
  });
  const keep = { p: sp.p, dir, status, kind, q, order, party, account, method };
  const href = (change: Record<string, string | undefined>) => buildHref("/payments", keep, { page: undefined, ...change });
  const chip = (c: Record<string, string | undefined>) => href({ dir: undefined, status: undefined, kind: undefined, ...c });
  const recordHref = order ? `/payments/new?kind=in&order=${order}` : "/payments/new";
  const canRecord = Object.values(list.canRecord).some(Boolean);
  // Money added by the team for a manager to verify (or sent back to the person who added it): it opens from here.
  const approver = can(me, "payments.record") || (can(me, "expenses.manage") && (await hasFeature("expenses")));
  // Not read: the box says so (a missing box would look like none waiting), with its way to the list.
  const waitingPart =
    approver || can(me, "money.submit")
      ? await part(approver ? "the money waiting to be verified" : "the money sent back to you", () =>
          api
            .get<{ counts: { pending: number; sent_back: number } }>("/submissions", { mine: approver ? undefined : "true", pageSize: 1 })
            .then((r) => (approver ? r.counts.pending : r.counts.sent_back)),
        )
      : null;
  const waiting = dataOf(waitingPart) ?? 0;
  const t = list.totals;
  const when = allDates ? "" : pr.period === pr.thisMonth ? " this month" : ` · ${pr.name}`;
  // The month filter: this month, the eleven before it, this year and last year.
  const months = lastMonths(pr.thisMonth).reverse();
  const periods = [
    ...months.map((m) => ({ value: m, label: MONTH.format(new Date(`${m}-01T00:00:00Z`)).replace(` ${today.slice(0, 4)}`, "") })),
    { value: today.slice(0, 4), label: `All of ${today.slice(0, 4)}` },
    { value: String(Number(today.slice(0, 4)) - 1), label: `All of ${Number(today.slice(0, 4)) - 1}` },
  ];

  return (
    <Stack>
      <PageHeader
        kind="list"
        crumbs={crumbsFor("/payments")}
        title="Payments"
        phoneStack
        summary={
          order || party ? (
            <>
              For {list.scope ?? "this record"} ·{" "}
              <Link href="/payments" className={linkClass}>
                All payments
              </Link>
            </>
          ) : undefined
        }
        more={
          // This list as it is filtered (review 24 Nov: the export ignored the tab and method and had no numbers).
          <ExportCsv what="payments" query={{ from: allDates ? undefined : pr.from, to: allDates ? undefined : pr.to, ...keep, p: undefined }} />
        }
        primary={
          canRecord ? (
            <ButtonLink href={recordHref} variant="strong">
              <Plus aria-hidden /> Record payment
            </ButtonLink>
          ) : undefined
        }
      />
      {isFailed(waitingPart) && <CouldNotLoad what={waitingPart.what} />}
      {waiting > 0 && (
        <Notice
          tone="todo"
          title={approver ? `${waiting} waiting to be verified` : `${waiting} sent back to you`}
          action={
            <ButtonLink href={approver ? "/approvals" : "/approvals?status=sent_back"} variant="secondary" size="sm">
              {approver ? "Verify" : "Open"}
            </ButtonLink>
          }
        >
          {approver ? "Added by the team, not counted yet." : "To correct and send again."}
        </Notice>
      )}
      <StatRow facts>
        <StatTile icon={ArrowDownToLine} iconColor={1} label={`In${when}`} {...moneyTile(t.in, main)} sub={`${t.inCount} receipt${t.inCount === 1 ? "" : "s"}`} />
        <StatTile icon={ArrowUpFromLine} iconColor={2} label={`Out${when}`} {...moneyTile(t.out, main)} sub={`${t.outCount} payment${t.outCount === 1 ? "" : "s"} out`} />
        <StatTile icon={Banknote} iconColor={4} label="Expenses" {...moneyTile(t.expenses, main)} sub={`${list.counts.expense} entr${list.counts.expense === 1 ? "y" : "ies"}`} />
      </StatRow>
      <LinkTabs
        label="Which payments"
        tabs={[
          { href: chip({}), label: "All", count: list.counts.all, active: !dir && !status && !kind },
          { href: chip({ dir: "in" }), label: "Received", count: list.counts.in, active: dir === "in" && !status },
          { href: chip({ dir: "out" }), label: "Paid", count: list.counts.out, active: dir === "out" && !status && !kind },
          { href: chip({ kind: "expense" }), label: "Expenses", count: list.counts.expense, active: kind === "expense" },
          { href: chip({ dir: "move" }), label: "Transfers", count: list.counts.move, active: dir === "move" },
          ...(list.counts.to_verify ? [{ href: chip({ status: "to_verify" }), label: "To verify", count: list.counts.to_verify, alert: true, active: status === "to_verify" }] : []),
          { href: chip({ status: "void" }), label: "Removed", count: list.counts.void, active: status === "void" },
        ]}
      />
      <FilterCard
        search="Search number, customer, reference…"
        value={q}
        keep={{ dir, status, kind, order, party }}
        clearHref={href({ q: undefined })}
        selects={[
          { name: "account", label: "Account", value: account, options: list.accounts.map((a) => ({ value: a.id, label: a.name })) },
          { name: "method", label: "Method", value: method, options: list.methods.map((m) => ({ value: m, label: m })) },
        ]}
        month={{
          name: "p",
          current: allDates ? "" : pr.period,
          // Opened for one order or party, no month means every date; else it means this month.
          base: order || party ? "" : pr.thisMonth,
          thisMonth: pr.thisMonth,
          label: allDates ? "Every date" : pr.isYear ? `All of ${pr.period}` : pr.name,
          options: [...(order || party ? [{ value: "", label: "Every date" }] : []), ...periods],
        }}
        count={countOf(list.total, "payment")}
      />
      <Card className="overflow-clip">
        {list.rows.length === 0 ? (
          <EmptyState
            framed
            title={q ? "No payment matches" : status === "void" ? "Nothing removed" : "No payments"}
            description={allDates ? "Payments recorded for it show here." : `Nothing was paid or received in ${pr.name}.`}
          />
        ) : (
          <>
            <PhoneList label="Payments" className="sm:hidden">
              {list.rows.map((r) => (
                <PhoneRow
                  key={`${r.kind}:${r.id}`}
                  href={paymentHref(r)}
                  muted={r.status === "void"}
                  title={r.party?.label ?? r.what}
                  line={`${r.number ? `${r.number} · ` : ""}${date(r.on)}${r.party ? ` · ${r.what}` : ""}`}
                  status={statusOf(r)}
                  figure={<Amount r={r} />}
                />
              ))}
            </PhoneList>
            <div className="hidden sm:block">
              <Table>
                <THead>
                  <tr>
                    <Th>Number</Th>
                    <Th>Date</Th>
                    <Th>Who · for</Th>
                    <Th>Method · account</Th>
                    <Th className="text-right">Amount</Th>
                    <Th>Recorded by</Th>
                    <Th>Status</Th>
                  </tr>
                </THead>
                <tbody>
                  {list.rows.map((r) => (
                    <DataRow key={`${r.kind}:${r.id}`} href={paymentHref(r)} className={cn(r.status === "void" && "text-muted line-through")}>
                      <Td className="whitespace-nowrap">{r.number ? <RefCode>{r.number}</RefCode> : <Dash />}</Td>
                      <Td className="text-sm whitespace-nowrap">{date(r.on)}</Td>
                      <Td className="min-w-56">
                        <Link href={paymentHref(r)} className="text-sm font-semibold hover:text-primary">
                          {r.party?.label ?? r.what}
                        </Link>
                        <span className="block text-xs text-text-2">
                          {[r.for.map((f) => f.label).join(", "), r.party ? r.what : null, r.reference ? `ref. ${r.reference}` : null].filter(Boolean).join(" · ")}
                        </span>
                      </Td>
                      {/* One column, as on the order's Payments received: the method, the account under it (e2e 24 Nov: eight
                          columns pushed Recorded by and Status out of a 1280 px laptop). */}
                      <Td className="text-sm">
                        <span className="block whitespace-nowrap">{r.method ?? <Dash />}</span>
                        {r.account && <span className="block text-xs text-text-2">{r.account}</span>}
                      </Td>
                      <Td className="text-right text-sm whitespace-nowrap">
                        <Amount r={r} />
                      </Td>
                      <Td className="text-sm">{r.by ?? <Dash />}</Td>
                      <Td>{statusOf(r)}</Td>
                    </DataRow>
                  ))}
                </tbody>
              </Table>
            </div>
          </>
        )}
      </Card>
      <Pager base="/payments" params={keep} page={page} pageSize={toPageSize(sp.size)} total={list.total} bare />
    </Stack>
  );
}

function Amount({ r }: { r: PaymentRow }) {
  return (
    <span className="tabular">
      {r.direction === "out" ? "– " : ""}
      {money(r.amount, r.currency)}
    </span>
  );
}
