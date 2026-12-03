import { redirect } from "next/navigation";
import { EXPENSE_CATEGORIES, type ExpenseCategory } from "@kebo/shared";
import { buildHref, Card, EmptyState, LinkTabs, PageHeader, Pager, StatRow, StatTile, toPage, toPageSize, Stack } from "@kebo/ui";
import { isMonth, lastMonths, monthEnd, monthOf, monthStart } from "@kebo/utils";
import { api } from "@/lib/api";
import { money, whole, companyToday, countOf } from "@/lib/format";
import { crumbsFor } from "@/lib/nav";
import { getPeople, getSettings } from "@/lib/loaders";
import { requirePermission } from "@/lib/session";
import type { ExpenseList, RepeatingCosts } from "@/lib/types-money";
import { PlanOff } from "@/components/common/plan-off";
import { ExportCsv } from "@/components/sheets/export-link";
import { Section } from "@/components/sections/section";
import { ExpenseList as Costs } from "@/features/money/components/expense-list";
import { RepeatingRow } from "@/features/money/components/company-costs";
import { AddCost, type CostSetup } from "@/components/money/cost-window";
import { COMPANY } from "@/components/money/cost-kinds";
import { companyKind } from "@/features/money/components/company-kinds";
import { moneyAccess } from "@/features/money/components/treasury";
import { FilterCard } from "@/components/common/filter-card";

export const metadata = { title: "Expenses" };

const HERE = "/money/company-costs";
const MONTH_YEAR = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
type Search = { p?: string; kind?: string; removed?: string; page?: string; size?: string; q?: string };

/** The first and the last day of a month ("2026-11"). */
const span = (month: string) => ({ from: monthStart(month), to: monthEnd(month) });

/**
 * Finance › Expenses (design "money, simple", board MCompany): what the company spends that is not a
 * cost of one order: rent, salaries, the office, and what is spent on customers and deals before there is
 * an order. A cost that comes every month is proposed here each month; one click confirms it. An order's
 * costs are on the order.
 */
export default async function CompanyCostsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const me = await requirePermission("sourcing.manage");
  const a = await moneyAccess(me);
  if (!a.managers) redirect("/forbidden");
  const crumbs = crumbsFor(HERE);
  if (!a.expenses) return <PlanOff title="Expenses" what="Expenses" crumbs={crumbs} />;
  const sp = await searchParams;
  const today = companyToday();
  const thisMonth = today.slice(0, 7);
  const month = isMonth(sp.p) && sp.p <= thisMonth ? sp.p : thisMonth;
  const prev = monthOf(month, -1);
  // Removed costs have a tab of their own, as on Payments (review 26 Nov): the other tabs list the live ones.
  const removed = sp.removed === "1";
  const category = !removed && (EXPENSE_CATEGORIES as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as ExpenseCategory) : undefined;
  const q = { kind: "company" };
  const text = sp.q?.trim() || undefined;
  const [list, unsearched, before, year, repeating, people, settings] = await Promise.all([
    api.get<ExpenseList>("/expenses", {
      ...q,
      ...span(month),
      category,
      q: text,
      removed: removed ? "only" : "none",
      page: String(toPage(sp.page)),
      pageSize: String(toPageSize(sp.size)),
    }),
    // The figures over the list are the month's, whatever is searched.
    text ? api.get<ExpenseList>("/expenses", { ...q, ...span(month), pageSize: "1" }) : null,
    api.get<ExpenseList>("/expenses", { ...q, ...span(prev), pageSize: "1" }),
    api.get<ExpenseList>("/expenses", { ...q, from: `${month.slice(0, 4)}-01-01`, to: `${month.slice(0, 4)}-12-31`, pageSize: "1" }),
    api.get<RepeatingCosts>("/expenses/repeating"),
    getPeople(),
    getSettings(),
  ]);
  const c = list.currency;
  const fx = { main: settings.sales.currency, rates: settings.sales.exchangeRates };
  const setup: CostSetup = { mainCurrency: fx.main, fx, today, people, for: COMPANY };
  const keep = { p: month === thisMonth ? undefined : month, kind: category, removed: removed ? "1" : undefined, q: sp.q };
  const href = (change: Record<string, string | undefined>) => buildHref(HERE, keep, { page: undefined, ...change });
  const monthName = MONTH_YEAR.format(new Date(`${month}-01T00:00:00Z`));
  // The month's total over every kind (the list may be narrowed to one, or searched).
  const month0 = unsearched ?? list;
  const monthTotal = month0.byCategory.reduce((t, k) => t + Number(k.total), 0);
  const monthCount = month0.byCategory.reduce((t, k) => t + k.count, 0);
  // The kinds' tabs count what the search finds, so each number is what its tab lists.
  const foundCount = list.byCategory.reduce((t, k) => t + k.count, 0);
  const change = Number(before.total) > 0 ? Math.round(((monthTotal - Number(before.total)) / Number(before.total)) * 100) : null;
  const biggest = month0.byCategory[0];
  // Every kind the company uses has its tab and its number, 0 in a month without one ("every tab shows its number"),
  // in a still order: the year's kinds by what they cost (the year holds this month, so every kind listed here),
  // then last month's (a month's first days) and the one asked for in the address. A search changes the numbers only.
  const counts = new Map(list.byCategory.map((k) => [k.category, k.count]));
  const kinds = [...new Set([...year.byCategory, ...before.byCategory].map((k) => k.category).concat(category ?? []))];

  return (
    <Stack>
      <PageHeader
        kind="list"
        crumbs={crumbs}
        title="Expenses"
        more={list.count > 0 ? <ExportCsv what="expenses" query={{ ...span(month), category, q: text }} /> : undefined}
        primary={<AddCost setup={setup} label="Add company cost" variant="strong" size="md" />}
      />
      <StatRow facts>
        <StatTile
          label={month === thisMonth ? "This month" : monthName}
          value={whole(monthTotal, c)}
          sub={`${monthCount} cost${monthCount === 1 ? "" : "s"}`}
        />
        <StatTile
          label={month === thisMonth ? "Last month" : "The month before"}
          value={whole(before.total, c)}
          // Says which month moved and which way (review 24 Nov, M-34: "+677% since").
          sub={change === null ? "—" : change === 0 ? `${month === thisMonth ? "This month" : monthName}: the same` : `${month === thisMonth ? "This month" : monthName}: ${change >= 900 ? `${Math.round(change / 100 + 1)} times as much` : `${Math.abs(change)}% ${change > 0 ? "more" : "less"}`}`}
        />
        <StatTile label={`In ${month.slice(0, 4)}`} value={whole(year.total, c)} sub={`${year.count} cost${year.count === 1 ? "" : "s"}`} />
        <StatTile
          label="Biggest kind"
          value={biggest ? companyKind(biggest.category) : "—"}
          sub={
            biggest && monthTotal > 0
              ? `${whole(biggest.total, c)} · ${Math.round((Number(biggest.total) / monthTotal) * 100)}%`
              : "nothing yet"
          }
        />
      </StatRow>

      {month === thisMonth && repeating.waiting.length > 0 && (
        <div>
          <Section title="To confirm this month" state={`${repeating.waiting.length} waiting`} tone="warn">
            <ul className="flex flex-col divide-y divide-line border-t border-line">
              {repeating.waiting.map((w) => (
                <RepeatingRow key={w.key} w={w} setup={setup} />
              ))}
            </ul>
          </Section>
        </div>
      )}

      <div>
        <LinkTabs
          label="Which kind"
          tabs={[
            { href: href({ kind: undefined, removed: undefined }), label: "All", count: foundCount, active: !category && !removed },
            ...kinds.map((k) => ({
              href: href({ kind: k, removed: undefined }),
              label: companyKind(k),
              count: counts.get(k) ?? 0,
              active: category === k,
            })),
            ...(list.removed > 0 || removed ? [{ href: href({ kind: undefined, removed: "1" }), label: "Removed", count: list.removed, active: removed }] : []),
          ]}
        />
      </div>

      <FilterCard
        search="Search what it was for, a note or who was paid…"
        value={sp.q}
        keep={{ kind: category, removed: removed ? "1" : undefined }}
        month={{
          name: "p",
          current: month,
          base: thisMonth,
          thisMonth,
          label: monthName,
          // This month and the eleven before it.
          options: lastMonths(thisMonth)
            .reverse()
            .map((m) => ({ value: m, label: MONTH_YEAR.format(new Date(`${m}-01T00:00:00Z`)) })),
        }}
        // What the tab lists (the removed ones are under Removed), so the tabs and the pages add up (M-27).
        count={removed ? `${list.listed} removed` : countOf(list.listed, "cost")}
      />

      <Card className="overflow-clip">
        {list.rows.length === 0 ? (
          removed ? (
            <EmptyState framed title="Nothing removed" description={`No cost of ${monthName} was removed.`} />
          ) : text ? (
            <EmptyState
              framed
              title="No cost matches"
              description={`Nothing in ${monthName} matches “${text}”. Try other words, or clear the search.`}
            />
          ) : (
            <EmptyState
              framed
              title={`No expenses in ${monthName}`}
              description="Add the rent, the salaries and the office's bills here. A cost of one order is added on that order."
            />
          )
        ) : (
          <>
            <Costs rows={list.rows} main={c} label={removed ? "Removed costs" : "Expenses"} />
            {/* The month's total in the main currency, each cost at its own rate (a removed cost counts for nothing). */}
            {!removed && (
              <p className="flex items-baseline justify-between gap-3 border-t-2 border-line-strong px-4 py-3 text-sm font-bold sm:px-5">
                <span>
                  Total{category ? ` · ${companyKind(category)}` : ""} · {monthName}
                </span>
                <span className="tabular">{money(list.total, c)}</span>
              </p>
            )}
          </>
        )}
      </Card>
      <Pager base={HERE} params={keep} page={list.page} pageSize={list.pageSize} total={list.listed} bare />
    </Stack>
  );
}
