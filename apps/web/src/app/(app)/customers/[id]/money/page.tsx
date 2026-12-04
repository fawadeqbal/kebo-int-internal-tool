import { Banknote, Printer } from "lucide-react";
import { can, PAYMENT_KIND_LABEL, PAYMENT_METHOD_LABEL } from "@kebo/shared";
import { ButtonLink, Card, CardHeader } from "@kebo/ui";
import { api } from "@/lib/api";
import { hasFeature, requireUser } from "@/lib/session";
import { getPeople, getSettings } from "@/lib/loaders";
import type { CustomerAccount, ExpenseList } from "@/lib/types-money";
import { CustomerSpending, WhereMoneyWent } from "@/features/customers/components/customer-spending";
import { customerOf, customerPaymentsOf } from "@/lib/party-data";
import { date, companyToday } from "@/lib/format";
import type { LedgerParty } from "@/lib/types-ledger";
import { StatementTable } from "@/components/money/statement-table";
import { customerTitle } from "@/lib/titles";
import { dataOf, failedWhat, part } from "@/lib/part";
import { CouldNotLoad } from "@/components/common/could-not-load";

export const generateMetadata = customerTitle("Finance");

/** One line of the statement: charged (what they owe more) or paid, and the balance after it. */
interface Line {
  key: string;
  date: string;
  what: string;
  sub?: string | null;
  order: { id: string; refNo: string } | null;
  account: string | null;
  charged: number;
  paid: number;
  balance: number;
}

/**
 * The customer's Money tab (board "Customer — Money tab (statement)"): Sold, Received, They owe (with what is
 * late) and Credit; then the statement — every order charged and every payment, with the balance after each —
 * from the ledger for those who see it, else from the orders and payments. Print and Record payment above it.
 */
export default async function CustomerMoneyTab({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await requireUser();
  const ledgerOn = can(me, "ledger.view");
  const today = companyToday();
  // Where their money went and what was spent on them: managers with expenses.
  const seesCosts = can(me, "expenses.manage") && (await hasFeature("expenses"));
  const [c, payPart, ledgerPart, accountPart, spentPart, people, settings] = await Promise.all([
    customerOf(id),
    customerPaymentsOf(id),
    ledgerOn ? part("the statement from the books", () => api.get<LedgerParty>(`/ledger/parties/customer/${id}`, { from: "2000-01-01", to: today })) : null,
    seesCosts ? part("where their money went", () => api.get<CustomerAccount>(`/customers/${id}/account`)) : null,
    seesCosts ? part("what was spent on them", () => api.get<ExpenseList>("/expenses", { customerId: id, pageSize: 100 })) : null,
    seesCosts ? getPeople() : null,
    seesCosts ? getSettings() : null,
  ]);
  const pay = dataOf(payPart);
  const ledger = dataOf(ledgerPart);
  const account = dataOf(accountPart);
  const spent = dataOf(spentPart);
  // Without the books' statement the one worked out from their orders and payments is shown, and it says so.
  const failed = failedWhat(payPart, ledgerPart, accountPart, spentPart);
  const totals = pay?.totals ?? [];
  const main = totals[0]?.currency ?? c.defaultCurrency;

  // The statement in the customer's main currency.
  let lines: Line[];
  if (ledger) {
    lines = ledger.rows
      .filter((r) => r.currency === main && !r.removed)
      .map((r) => {
        const what = [r.typeLabel, r.ref].filter(Boolean).join(" ");
        return {
          key: r.id,
          date: r.date,
          what,
          sub: r.memo && r.memo !== r.typeLabel && r.memo !== what ? r.memo : null,
          order: r.order,
          account: Number(r.credit) > 0 ? (r.counter?.label ?? null) : null,
          charged: Number(r.debit),
          paid: Number(r.credit),
          balance: Number(r.balance),
        };
      });
  } else {
    const events = [
      ...(pay?.orders ?? [])
        .filter((o) => o.currency === main && o.status !== "cancelled")
        .map((o) => ({
          key: o.id,
          date: o.orderedOn,
          what: `Sales order ${o.refNo}`,
          sub: null,
          order: { id: o.id, refNo: o.refNo },
          account: null,
          charged: Number(o.total),
          paid: 0,
        })),
      ...(pay?.payments ?? [])
        .filter((p) => p.currency === main && !p.voided)
        .map((p) => ({
          key: p.id,
          date: p.paidOn,
          what: `Payment${p.reference ? ` ${p.reference}` : ""}`,
          sub: PAYMENT_KIND_LABEL[p.kind],
          order: p.order,
          account: PAYMENT_METHOD_LABEL[p.method],
          charged: 0,
          paid: Number(p.amount),
        })),
    ].sort((a, b) => a.date.localeCompare(b.date) || b.charged - a.charged);
    let running = 0;
    lines = events.map((e) => ({ ...e, balance: (running += e.charged - e.paid) }));
  }

  return (
    <div className="flex flex-col gap-4">
      {failed && <CouldNotLoad what={failed} />}
      {account && <WhereMoneyWent a={account} />}

      <Card className="overflow-clip">
        <CardHeader
          title={
            <span>
              Statement {lines.length > 0 && <span className="text-xs font-normal text-muted">· since {date(lines[0]!.date)}</span>}
            </span>
          }
          actions={
            <span className="flex flex-wrap gap-2">
              {ledgerOn && (
                <ButtonLink
                  href={`/print/ledger/customer/${c.id}?from=${lines[0]?.date ?? today}&to=${today}&cur=${main}`}
                  size="sm"
                  prefetch={false}
                >
                  <Printer aria-hidden /> Print statement
                </ButtonLink>
              )}
              {can(me, "payments.record") && (
                <ButtonLink href={`/payments/new?kind=in&customer=${c.id}&back=/customers/${c.id}/money`} variant="secondary" size="sm">
                  <Banknote aria-hidden /> Record payment
                </ButtonLink>
              )}
            </span>
          }
        />
        <StatementTable
          lines={lines.map((l) => ({ ...l, added: l.charged, strong: !!l.paid }))}
          added={{ label: "Charged", word: "charged" }}
          currency={main}
          empty="Nothing yet: their orders and payments show here as a statement, with the balance after each."
        />
      </Card>

      {spent && people && settings && (
        <CustomerSpending
          list={spent}
          customerId={c.id}
          setup={{
            mainCurrency: settings.sales.currency,
            fx: { main: settings.sales.currency, rates: settings.sales.exchangeRates },
            today,
            people,
            for: { place: "customer", id: c.id, customerId: c.id, label: c.name },
          }}
        />
      )}
    </div>
  );
}
