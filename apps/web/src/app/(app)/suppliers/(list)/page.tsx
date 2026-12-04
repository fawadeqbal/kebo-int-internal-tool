import { redirect } from "next/navigation";
import Link from "next/link";
import { Clock, Factory, type List, Plus, ShoppingCart, TrendingUp, X } from "lucide-react";
import { can } from "@kebo/shared";
import { RefCode, buildHref, ButtonLink, Card, LinkTabs, DataRow, EmptyState, PageHeader, Pager, PhoneList, PhoneRow, StatRow, StatTile, StatusBadge, Td, Th, THead, toPage, toPageSize, Stack } from "@kebo/ui";
import { ExportCsv } from "@/components/sheets/export-link";
import { api } from "@/lib/api";
import { PartyExcel } from "@/components/sheets/party-excel";
import { DataTable } from "@/components/common/data-table";
import { FilterCard } from "@/components/common/filter-card";
import { OpenPanelButton } from "@/components/common/panel";
import { importSuppliersAction, saveSupplierAction } from "@/features/suppliers/actions";
import { SupplierPanel } from "@/features/suppliers/components/supplier-form";
import { hasFeature, requirePermission } from "@/lib/session";
import type { Paged } from "@/lib/types";
import type { SupplierGroups } from "@/lib/types-facts";
import type { SupplierDetail, SupplierRow, Owed } from "@/lib/types-people";
import { crumbsFor, labelFor } from "@/lib/nav";
import { plural, short, whole, countOf } from "@/lib/format";
import { getPeople } from "@/lib/loaders";
import { supplierPanelOf } from "@/lib/old-addresses";
import { dataOf, failedWhat, part } from "@/lib/part";
import { CouldNotLoad } from "@/components/common/could-not-load";

export const metadata = { title: "Suppliers" };

type Params = Record<string, string | undefined>;
type List = Paged<SupplierRow & { city: string | null }> & { cities: string[]; waiting: number; counts?: { all: number; offers: number; none: number; mine: number } };

/** How to reach them, in a few words: "Mr. Zhang · WeChat zhang_jpm". */
const reach = (f: SupplierRow) => [f.contactPerson, f.wechat ? `WeChat ${f.wechat}` : (f.email ?? f.phone)].filter(Boolean).join(" · ");

const STATUSES = [
  { value: "offers", label: "Offers in" },
  { value: "none", label: "No offers yet" },
];

/**
 * Suppliers (board "Suppliers — list"): Export CSV and Add supplier; Suppliers, We owe, Bought this year and
 * Offers waiting; search with City, Owner and Status; each supplier with its city, who looks after it, orders,
 * offers, what we bought from it, what we owe it and where things stand. Never shown to customers.
 */
export default async function SuppliersPage({ searchParams }: { searchParams: Promise<Params> }) {
  const me = await requirePermission("sourcing.manage");
  const sp = await searchParams;
  const panelNow = supplierPanelOf(sp.panel);
  if (panelNow) redirect(buildHref("/suppliers", {}, { ...sp, panel: panelNow }));
  const status = STATUSES.find((x) => x.value === sp.status)?.value;
  const mineTab = sp.show === "mine";
  const keep = { q: sp.q, city: sp.city || undefined, owner: sp.owner || undefined, status, show: mineTab ? "mine" : undefined };
  const query = { q: sp.q?.trim() || undefined, city: keep.city, owner: keep.owner === "me" ? me.id : keep.owner, status, mine: mineTab ? "true" : undefined };
  const panel = sp.panel === "new-supplier" || (sp.panel === "edit-supplier" && sp.id) ? sp.panel : undefined;
  const money = can(me, "expenses.manage") && can(me, "reports.view") && (await hasFeature("insights"));
  const year = new Date().getFullYear();
  const [data, all, mine, peoplePart, editingPart, owedPart, groupsPart, yearPart, lastYearPart] = await Promise.all([
    api.get<List>("/suppliers", { ...query, page: toPage(sp.page), pageSize: toPageSize(sp.size) }),
    api.get<List>("/suppliers", { pageSize: 1 }),
    api.get<List>("/suppliers", { pageSize: 1, mine: "true" }),
    part("the people to choose from", () => getPeople()),
    panel === "edit-supplier" ? part("the supplier to edit", () => api.get<SupplierDetail>(`/suppliers/${sp.id}`)) : null,
    // What we owe each supplier and what we bought from it (people who see money, with Insights).
    money ? part("what we owe suppliers", () => api.get<Owed>("/insights/facts/owed", { side: "payable" })) : null,
    money ? part("what we bought from each supplier", () => api.get<SupplierGroups>("/insights/facts/suppliers/groups", { period: "all", by: "supplier" })) : null,
    money
      ? part("this year's buying", () =>
          api.get<SupplierGroups>("/insights/facts/suppliers/groups", {
            period: "all",
            by: "supplier",
            from: `${year}-01-01`,
            to: `${year}-12-31`,
          }),
        )
      : null,
    money
      ? part("last year's buying", () =>
          api.get<SupplierGroups>("/insights/facts/suppliers/groups", {
            period: "all",
            by: "supplier",
            from: `${year - 1}-01-01`,
            to: `${year - 1}-12-31`,
          }),
        )
      : null,
  ]);
  const people = dataOf(peoplePart) ?? [];
  const editing = dataOf(editingPart);
  const owed = dataOf(owedPart);
  const groups = dataOf(groupsPart);
  const thisYear = dataOf(yearPart);
  const lastYear = dataOf(lastYearPart);
  // The parts that could not be read, said once at the top (the rest of the page works).
  const failed = failedWhat(peoplePart, editingPart, owedPart, groupsPart, yearPart, lastYearPart);
  const owes = new Map((owed?.rows ?? []).map((r) => [r.partyId, r]));
  const bought = new Map((groups?.rows ?? []).map((r) => [r.key, r]));
  const owedTotal = (owed?.rows ?? []).reduce((t, r) => t + Number(r.total), 0);
  const overdueTotal = (owed?.rows ?? []).reduce((t, r) => t + Number(r.overdue), 0);
  const spend = (g: SupplierGroups | null) => (g?.rows ?? []).reduce((t, r) => t + Number(r.spend ?? 0), 0);
  const boughtYear = spend(thisYear);
  const boughtLast = spend(lastYear);
  const filtered = !!(sp.q || keep.city || keep.owner || status || mineTab);
  const people_ = people.map((p) => ({ value: p.id, label: p.id === me.id ? "Me" : p.name }));

  /** Where things stand with the supplier, in a word. */
  const stateOf = (f: SupplierRow) => {
    const o = owes.get(f.id);
    if (o && Number(o.overdue) > 0.005) return <StatusBadge meaning="bad">Payment late</StatusBadge>;
    if (o) return <StatusBadge meaning="warn">To pay</StatusBadge>;
    if (f._count.quotes > 0) return <StatusBadge meaning="ok">Offers in</StatusBadge>;
    return <StatusBadge meaning="neutral">No offers yet</StatusBadge>;
  };

  return (
    <Stack>
      <PageHeader
        kind="list"
        crumbs={crumbsFor("/suppliers")}
        title={labelFor("/suppliers")}
        papers={
          <>
            <PartyExcel kind="suppliers" importAction={importSuppliersAction} />
          </>
        }
        more={<ExportCsv what="suppliers" query={query} />}
        primary={
          <OpenPanelButton panel="new-supplier" variant="strong" label="Add supplier">
            <Plus aria-hidden /> <span className="sm:hidden">Add</span>
            <span className="max-sm:hidden">Add supplier</span>
          </OpenPanelButton>
        }
      />

      {failed && <CouldNotLoad what={failed} />}
      <StatRow facts>
        <StatTile
          icon={Factory}
          iconColor={1}
          label="Suppliers"
          value={all.total}
          sub={mine.total ? `${mine.total} looked after by you` : "nobody's yet"}
          href={mine.total ? "/suppliers?show=mine" : undefined}
        />
        {owed && (
          <StatTile
            icon={ShoppingCart}
            iconColor={2}
            label="We owe"
            value={short(owedTotal, owed.currency)}
            tone={overdueTotal > 0.005 ? "bad" : undefined}
            sub={
              overdueTotal > 0.005
                ? `${short(overdueTotal, owed.currency)} past its date`
                : `to ${plural(owed.rows.length, "supplier", "suppliers")}`
            }
            href="/money/payables"
          />
        )}
        {thisYear && (
          <StatTile
            icon={TrendingUp}
            iconColor={3}
            label="Bought this year"
            value={short(boughtYear, thisYear.currency)}
            sub={
              boughtLast > 0
                ? `${boughtYear >= boughtLast ? "▲" : "▼"} ${Math.abs(Math.round(((boughtYear - boughtLast) / boughtLast) * 100))}%`
                : `${year}`
            }
          />
        )}
        <StatTile icon={Clock} iconColor={4} label="Offers waiting" value={data.waiting} sub="asked for prices, no answer yet" />
      </StatRow>

      <LinkTabs
        label="Which suppliers"
        tabs={[
          { href: buildHref("/suppliers", keep, { status: undefined, show: undefined, page: undefined }), label: "All", count: data.counts?.all, active: !status && !mineTab },
          { href: buildHref("/suppliers", keep, { status: "offers", show: undefined, page: undefined }), label: "Offers in", count: data.counts?.offers, active: status === "offers" && !mineTab },
          { href: buildHref("/suppliers", keep, { status: "none", show: undefined, page: undefined }), label: "No offers yet", count: data.counts?.none, active: status === "none" && !mineTab },
          { href: buildHref("/suppliers", keep, { status: undefined, show: "mine", page: undefined }), label: "Mine", count: data.counts?.mine, active: mineTab },
        ]}
      />

      <FilterCard
        count={countOf(data.total, "supplier")}
        search="Search supplier, person, WeChat…"
        value={sp.q}
        keep={{ status, show: keep.show }}
        clearHref={buildHref("/suppliers", keep, { q: undefined })}
        selects={[
          { name: "city", label: "City", value: keep.city, options: data.cities.map((c) => ({ value: c, label: c })) },
          { name: "owner", label: "Responsible person", value: keep.owner, options: [{ value: "none", label: "Nobody yet" }, ...people_] },
        ]}
      />

      <Card className="overflow-clip">
        {data.rows.length === 0 ? (
          <EmptyState
            icon={Factory}
            title={filtered ? "No suppliers match" : "No suppliers yet"}
            description={
              filtered
                ? "Try another name or filter, or clear the filters."
                : "Add the suppliers you buy from: their offers, orders and what we owe them show here."
            }
            action={
              filtered ? (
                <ButtonLink href="/suppliers">
                  <X aria-hidden /> Clear filters
                </ButtonLink>
              ) : (
                <OpenPanelButton panel="new-supplier">
                  <Plus aria-hidden /> Add the first supplier
                </OpenPanelButton>
              )
            }
          />
        ) : (
          <>
            <PhoneList label="Suppliers">
              {data.rows.map((f) => (
                <PhoneRow
                  key={f.id}
                  href={`/suppliers/${f.id}`}
                  flash={sp.saved === f.id}
                  title={f.name}
                  line={[f.city, f.owner?.name, plural(f._count.quotes, "offer")].filter(Boolean).join(" · ")}
                  status={stateOf(f)}
                  figure={owed && owes.has(f.id) ? whole(owes.get(f.id)!.total, owed.currency) : undefined}
                />
              ))}
            </PhoneList>
            <DataTable label="Suppliers" clearParam="saved" className="max-sm:hidden">
              <THead>
                <tr>
                  <Th>Code</Th>
                  <Th>Supplier</Th>
                  <Th>City</Th>
                  <Th>Responsible person</Th>
                  {groups && <Th className="text-right">Orders</Th>}
                  <Th className="text-right">Offers</Th>
                  {groups && <Th className="text-right">Bought</Th>}
                  {owed && <Th className="text-right">We owe</Th>}
                  <Th>Status</Th>
                </tr>
              </THead>
              <tbody>
                {data.rows.map((f) => {
                  const g = bought.get(f.id);
                  return (
                    <DataRow key={f.id} href={`/suppliers/${f.id}`} flash={sp.saved === f.id}>
                      <Td>{f.supplierCode ? <RefCode>{f.supplierCode}</RefCode> : "—"}</Td>
                      <Td>
                        <Link href={`/suppliers/${f.id}`} className="font-semibold hover:text-primary">
                          {f.name}
                        </Link>
                        <span className="block text-xs text-text-2">{reach(f) || "No contact details"}</span>
                      </Td>
                      <Td>{f.city ?? "—"}</Td>
                      <Td>{f.owner?.name ?? "—"}</Td>
                      {groups && <Td className="text-right tabular">{g?.orders ?? 0}</Td>}
                      <Td className="text-right tabular">{f._count.quotes}</Td>
                      {groups && (
                        <Td className="text-right whitespace-nowrap tabular">
                          {g && Number(g.spend) > 0 ? whole(g.spend, groups.currency) : "—"}
                        </Td>
                      )}
                      {owed && (
                        <Td className="text-right font-bold whitespace-nowrap tabular">
                          {owes.has(f.id) ? whole(owes.get(f.id)!.total, owed.currency) : <span className="font-normal">—</span>}
                        </Td>
                      )}
                      <Td>{stateOf(f)}</Td>
                    </DataRow>
                  );
                })}
              </tbody>
            </DataTable>
          </>
        )}
      </Card>
      <Pager base="/suppliers" params={keep} page={data.page} pageSize={data.pageSize} total={data.total} bare />

      {panel && (panel === "new-supplier" || editing) && (
        <SupplierPanel
          key={editing?.id ?? "new"}
          action={saveSupplierAction.bind(null, editing?.id ?? null, editing?.updatedAt ?? null)}
          supplier={editing}
          people={people}
          meId={me.id}
        />
      )}
    </Stack>
  );
}
