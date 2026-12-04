import { notFound } from "next/navigation";
import { Printer } from "lucide-react";
import { can } from "@kebo/shared";
import { ButtonLink, Card, CardHeader, StatRow, StatTile } from "@kebo/ui";
import { api } from "@/lib/api";
import { requirePermission, hasFeature } from "@/lib/session";
import { supplierOf, supplierPayablesOf } from "@/lib/party-data";
import { whole, companyToday } from "@/lib/format";
import type { ExpenseList } from "@/lib/types-money";
import type { SupplierOrders } from "@/lib/types-facts";
import type { LedgerParty } from "@/lib/types-ledger";
import { StatementTable } from "@/components/money/statement-table";
import { supplierTitle } from "@/lib/titles";
import { dataOf, failedWhat, part } from "@/lib/part";
import { CouldNotLoad } from "@/components/common/could-not-load";

export const generateMetadata = supplierTitle("Finance");

interface Line {
  key: string;
  date: string | null;
  what: string;
  sub?: string | null;
  order: { id: string; refNo: string } | null;
  account: string | null;
  owed: number;
  paid: number;
  balance: number;
}

/**
 * The supplier's Costs tab (board "Supplier — Costs tab (statement)", managers): Bought, Paid, We owe and the
 * other costs on it; then the statement — every purchase and every payment to the supplier, with what we owe
 * after each — from the ledger for those who see it, else order by order. Print statement above it (Pay supplier is the record's one button, at its top).
 */
export default async function SupplierCosts({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await requirePermission("sourcing.manage");
  if (!(can(me, "expenses.manage") && (await hasFeature("expenses")))) notFound();
  const today = companyToday();
  const ledgerOn = can(me, "ledger.view");
  const insights = can(me, "reports.view") && (await hasFeature("insights"));
  const [f, costsPart, payablesPart, posPart, ledgerPart] = await Promise.all([
    supplierOf(id),
    part("its other costs", () => api.get<ExpenseList>("/expenses", { supplierId: id })),
    supplierPayablesOf(id),
    insights ? part("its orders", () => api.get<SupplierOrders>("/insights/facts/supplier-orders", { supplierId: id })) : null,
    ledgerOn ? part("the statement from the books", () => api.get<LedgerParty>(`/ledger/parties/supplier/${id}`, { from: "2000-01-01", to: today })) : null,
  ]);
  const costs = dataOf(costsPart);
  const pos = dataOf(posPart);
  const ledger = dataOf(ledgerPart);
  const payables = dataOf(payablesPart) ?? [];
  const failed = failedWhat(costsPart, payablesPart, posPart, ledgerPart);
  const orders = (pos?.rows ?? []).filter((o) => o.status !== "cancelled");
  const cur = orders[0]?.currency ?? payables[0]?.currency ?? ledger?.currencies[0]?.currency ?? "CNY";

  let lines: Line[];
  if (ledger) {
    lines = ledger.rows
      .filter((r) => r.currency === cur && !r.removed)
      .map((r) => {
        const what = [r.typeLabel, r.ref].filter(Boolean).join(" ");
        return {
          key: r.id,
          date: r.date,
          what,
          sub: r.memo && r.memo !== r.typeLabel && r.memo !== what ? r.memo : null,
          order: r.order,
          account: Number(r.debit) > 0 ? (r.counter?.label ?? null) : null,
          owed: Number(r.credit),
          paid: Number(r.debit),
          balance: Number(r.balance),
        };
      });
  } else {
    let running = 0;
    lines = [...orders]
      .filter((o) => o.currency === cur)
      .reverse()
      .map((o) => ({
        key: o.orderId,
        date: o.orderedOn,
        what: `Bought for ${o.refNo}`,
        sub: Number(o.paid) > 0 ? `${whole(o.paid, cur)} paid` : null,
        order: { id: o.orderId, refNo: o.refNo },
        account: null,
        owed: Number(o.owed),
        paid: Number(o.paid),
        balance: (running += Number(o.owed) - Number(o.paid)),
      }));
  }
  const first = lines.find((l) => l.date)?.date ?? today;

  return (
    <div className="flex flex-col gap-4">
      {failed && <CouldNotLoad what={failed} />}
      {/* Bought, Paid and We owe are the side panel's Money box; only what it does not say is here, in the facts line. */}
      <StatRow facts>
        <StatTile label="Other costs" value={costs ? whole(costs.total, costs.currency) : "—"} sub="visits, inspections" />
      </StatRow>

      <Card className="overflow-clip">
        <CardHeader
          title="Statement"
          actions={
            <span className="flex flex-wrap gap-2">
              {ledgerOn && (
                <ButtonLink
                  href={`/print/ledger/supplier/${f.id}?from=${first}&to=${today}&cur=${cur}`}
                  size="sm"
                  prefetch={false}
                >
                  <Printer aria-hidden /> Print statement
                </ButtonLink>
              )}
            </span>
          }
        />
        <StatementTable
          lines={lines.map((l) => ({ ...l, added: l.owed, strong: !!l.paid && !l.owed }))}
          added={{ label: "Owed", word: "owed" }}
          currency={cur}
          empty="Nothing bought yet. What we buy from this supplier and what we pay it show here, with what we owe after each."
        />
      </Card>
    </div>
  );
}
