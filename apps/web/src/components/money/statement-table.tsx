import type { ReactNode } from "react";
import { EmptyLine, PhoneList, PhoneRow, RefCode, Td, Th, THead, Tr } from "@kebo/ui";
import { DataTable } from "@/components/common/data-table";
import { date } from "@/lib/format";

/*
 * A party's statement, line by line with the balance after each: a customer's Money tab (charged, paid, they owe)
 * and a supplier's Costs tab (owed, paid, we owe). A phone shows a row per line; a wider screen the table.
 */

export interface StatementLine {
  key: string;
  /** None for a line with no day (a supplier's order not yet dated). */
  date: string | null;
  what: string;
  sub?: string | null;
  order?: { id: string; refNo: string } | null;
  account?: string | null;
  /** What the line added (charged to the customer, owed to the supplier). */
  added: number;
  paid: number;
  balance: number;
  /** A payment: its words are bold. */
  strong: boolean;
}

/** 1,234.50: two decimals, always. */
const two = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** An amount that is there, or nothing. */
const amount = (v: number) => (Math.abs(v) < 0.005 ? "" : two(v));

export function StatementTable({
  lines,
  added,
  currency,
  empty,
}: {
  lines: StatementLine[];
  /** The column for what a line added, and its word on a phone: "Charged"/"charged", "Owed"/"owed". */
  added: { label: string; word: string };
  currency: string;
  empty: ReactNode;
}) {
  if (lines.length === 0) return <EmptyLine inset>{empty}</EmptyLine>;
  const addedSum = lines.reduce((s, l) => s + l.added, 0);
  const paidSum = lines.reduce((s, l) => s + l.paid, 0);
  const closing = lines[lines.length - 1]!.balance;
  const day = (l: StatementLine) => (l.date ? date(l.date) : "—");
  return (
    <>
      {/* A phone: a row per line — what, its day and order, what it moved; the balance after it on the right. */}
      <PhoneList label="Statement">
        {lines.map((l) => (
          <PhoneRow
            key={l.key}
            href={l.order ? `/orders/${l.order.id}` : undefined}
            title={l.what}
            line={[
              day(l),
              l.order?.refNo,
              Math.abs(l.added) >= 0.005 ? `${added.word} ${amount(l.added)}` : null,
              l.paid ? `paid ${amount(l.paid)}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            figure={two(l.balance)}
          />
        ))}
      </PhoneList>
      <div className="max-sm:hidden">
        <DataTable label="Statement">
          <THead>
            <tr>
              <Th>Date</Th>
              <Th>What</Th>
              <Th>Order</Th>
              <Th>Account</Th>
              <Th className="text-right">{added.label}</Th>
              <Th className="text-right">Paid</Th>
              <Th className="text-right">Balance</Th>
            </tr>
          </THead>
          <tbody>
            {lines.map((l) => (
              <Tr key={l.key} href={l.order ? `/orders/${l.order.id}` : undefined}>
                <Td className="whitespace-nowrap">{day(l)}</Td>
                <Td>
                  <span className={l.strong ? "block font-semibold" : "block"}>{l.what}</span>
                  {l.sub && <span className="block text-xs text-text-2">{l.sub}</span>}
                </Td>
                <Td>{l.order ? <RefCode href={`/orders/${l.order.id}`}>{l.order.refNo}</RefCode> : "—"}</Td>
                <Td>{l.account ?? "—"}</Td>
                <Td className="text-right tabular">{amount(l.added)}</Td>
                <Td className="text-right tabular">{amount(l.paid)}</Td>
                <Td className="text-right tabular">{two(l.balance)}</Td>
              </Tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line bg-faint font-bold">
              <Td colSpan={3} />
              <Td>Total ({currency})</Td>
              <Td className="text-right tabular">{amount(addedSum) || "0.00"}</Td>
              <Td className="text-right tabular">{amount(paidSum) || "0.00"}</Td>
              <Td className="text-right tabular">{two(closing)}</Td>
            </tr>
          </tfoot>
        </DataTable>
      </div>
    </>
  );
}
