"use client";

import { type ReactNode } from "react";
import { supplierTaxMinor, formatMinor, toMinor } from "@kebo/money";
import { lineNumbers } from "@kebo/shared";
import { cn, Badge, EmptyLine, Dash } from "@kebo/ui";
import { type LineColumn, type LineMove, type LineResult, type LineRow, type LineValues, type NewLine } from "@/components/lines/line-table";
import type { ActionState } from "@/lib/actions";
import type { SupplierQuoteView } from "@/lib/types-deals";
import type { OfferLineResult } from "@/features/deals/sourcing-actions";
import { convertText, type Fx } from "@/lib/fx";
import { Totals } from "@/components/records/totals";
import { type LineHandlers } from "@/components/edits/batch-lines";

export interface OfferLineActions {
  add: (quoteId: string, body: object) => Promise<OfferLineResult>;
  edit: (lineId: string, body: object) => Promise<OfferLineResult>;
  move: (lineId: string, body: object) => Promise<OfferLineResult>;
  remove: (lineId: string, reason?: string) => Promise<OfferLineResult>;
  copy: (quoteId: string, fromQuoteId: string) => Promise<OfferLineResult>;
  removeFile: (fileId: string, prev: ActionState, form: FormData) => Promise<ActionState>;
}

/** A line as the offer's API takes it; a blank tax % is the offer's (`offerRate`, or the API's when not given). */
export function toBody(v: LineValues, offerRate?: number) {
  return {
    description: v.description,
    model: v.model?.trim() || null,
    requestedItemId: v.requestedItemId || null,
    quantity: (v.quantity ?? "").replace(/,/g, "").trim(),
    unit: v.unit?.trim() || "pcs",
    unitPrice: (v.unitPrice ?? "").replace(/,/g, "").trim() || "0",
    taxRate: (v.taxRate ?? "").trim() || (offerRate === undefined ? undefined : String(offerRate)),
    alternativeOfId: v.alternativeOfId || null,
  };
}


/* ---------------------------------------------------------------- the offer's window and its page */

/** "4 lines, 2 parts". */
export function linesCount(rows: { parentKey: string | null }[]) {
  const parts = rows.filter((r) => r.parentKey).length;
  const lines = rows.length - parts;
  return [`${lines} item${lines === 1 ? "" : "s"}`, parts ? `${parts} part${parts === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
}

/** The lines in Review (a new offer): number, what, how many, the line's total. */
export function LinesReview({ rows, currency, tax }: { rows: LineRow[]; currency: string; tax: Omit<Parameters<typeof OfferTotals>[0], "rows" | "currency"> }) {
  if (!rows.length) return <EmptyLine className="px-4 py-3">No items yet.</EmptyLine>;
  const numbers = lineNumbers(rows.map((r) => ({ key: r.key, parentKey: r.parentKey })));
  return (
    <>
      <table className="w-full text-md">
        <tbody>
          {rows.map((r, i) => {
            const p = Number((r.values.unitPrice ?? "").replace(/,/g, ""));
            const n = Number((r.values.quantity ?? "").replace(/,/g, ""));
            return (
              <tr key={r.key} className="border-t border-line first:border-t-0">
                <td className="w-12 px-4 py-2 text-text-2 tabular">{numbers[i]}</td>
                <td className={cn("py-2", r.parentKey && "pl-4")}>{(r.values.description ?? "").split("\n")[0]}</td>
                <td className="w-24 px-3 py-2 text-right tabular">
                  {r.values.quantity} {r.values.unit}
                </td>
                <td className="w-32 px-4 py-2 text-right font-semibold tabular">{p && Number.isFinite(p * n) ? formatMinor(Math.round(toMinor(p) * n), currency) : <Dash />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="border-t border-line bg-surface-2/50 px-1">
        <OfferTotals rows={rows} currency={currency} {...tax} />
      </div>
    </>
  );
}

/** The offer's saved lines as rows of the line table. */
export function offerRows(lines: SupplierQuoteView["lines"]): LineRow[] {
  return lines.map((l) => ({
    key: l.id,
    parentKey: l.parentId,
    values: {
      description: l.description,
      model: l.model ?? "",
      requestedItemId: l.requestedItemId ?? "",
      quantity: l.quantity,
      unit: l.unit,
      unitPrice: l.unitPrice,
      taxRate: String(l.taxRate),
      alternativeOfId: l.alternativeOfId ?? "",
    },
  }));
}

/** The offer's line calls (one change, one call), for the offer `id` (a new offer's, once it is saved). */
export function offerLineHandlers(id: string, q: SupplierQuoteView | null, lines: OfferLineActions): LineHandlers {
  const had = new Set((q?.lines ?? []).map((l) => l.id));
  const result = (r: OfferLineResult): LineResult => {
    if (!r.ok) return { ok: false, message: r.message, reasonChoices: r.reasonChoices };
    return { ok: true, keys: r.offer.lines.filter((l) => !had.has(l.id)).map((l) => l.id) };
  };
  return {
    onAdd: async (newLines: NewLine[], at, reason) =>
      result(await lines.add(id, { lines: newLines.map((l) => ({ ...toBody(l.values), partOf: l.partOf })), afterId: at.afterKey, parentId: at.parentKey, reason })),
    onEdit: async (key, values, reason) => {
      const body: Record<string, unknown> = { reason };
      const full = toBody(values);
      for (const k of Object.keys(values)) body[k] = full[k as keyof typeof full];
      return result(await lines.edit(key, body));
    },
    onRemove: async (key, reason) => result(await lines.remove(key, reason)),
    onMove: async (key, to: LineMove, reason) => result(await lines.move(key, { to, reason })),
  };
}

/** A new offer's lines, in the same save as the offer: a part or another spec names its line by its place. */
export function newOfferLines(rows: LineRow[], taxRate: number, startRate: number) {
  const at = new Map(rows.map((r, n) => [r.key, n]));
  return rows.map((r) => {
    const { alternativeOfId, ...body } = toBody({ ...r.values, taxRate: String(lineRate(r.values.taxRate, taxRate, startRate)) });
    return { ...body, partOf: r.parentKey ? (at.get(r.parentKey) ?? null) : null, specOf: alternativeOfId ? (at.get(alternativeOfId) ?? null) : null };
  });
}

/** Lines given with their own ids and parents, as new rows (parts under their line). */
export function newLinesOf(src: { id: string; parentId: string | null; values: LineValues }[]): NewLine[] {
  const at = new Map(src.map((l, n) => [l.id, n]));
  return src.map((l) => ({ values: l.values, partOf: l.parentId ? (at.get(l.parentId) ?? null) : null }));
}

/** 198,300.00: an amount without its currency (the column's name says it). */
export const plainAmount = (minor: number) => (minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * A line's tax % as it will be saved: a line at the offer's saved % follows the offer's % (it changes with it);
 * a line at another % keeps its own.
 */
export function lineRate(raw: string | undefined, taxRate: number, savedRate = taxRate): number {
  const r = Number(String(raw ?? "").replace(/,/g, ""));
  if (String(raw ?? "").trim() === "" || !Number.isFinite(r)) return taxRate;
  return r === Number(savedRate) ? taxRate : r;
}

/**
 * Under the lines (design 18 Nov): Before tax · Tax (added, or the part included) · Total with tax, and the total
 * in the main currency; no tax at all: "Total · no tax". From the lines as they are now (other specs left out).
 */
/** An offer's sums from its lines as they are now (other specs left out), in minor units, by tax rate. */
export function offerSums(rows: LineRow[], taxRate: number, savedRate: number, included: boolean) {
  const byRate = new Map<number, { amount: number; lines: number }>();
  let sum = 0;
  for (const r of rows) {
    if (r.values.alternativeOfId) continue;
    const p = Number((r.values.unitPrice ?? "").replace(/,/g, ""));
    const n = Number((r.values.quantity ?? "").replace(/,/g, ""));
    if (!Number.isFinite(p) || !Number.isFinite(n) || !p) continue;
    const m = Math.round(toMinor(p) * n);
    const rate = lineRate(r.values.taxRate, taxRate, savedRate);
    const g = byRate.get(rate) ?? { amount: 0, lines: 0 };
    byRate.set(rate, { amount: g.amount + m, lines: g.lines + 1 });
    sum += m;
  }
  const tax = [...byRate].reduce((t, [r, g]) => t + supplierTaxMinor(g.amount, r, included), 0);
  const rates = [...byRate.keys()].sort((a, b) => b - a);
  const noTax = rates.every((r) => r === 0) && taxRate === 0;
  return { byRate, sum, tax, rates, noTax, total: included ? sum : sum + tax };
}

/** The big line of an offer's totals, for a phone's footer: "Total with tax · CNY 110,740.00". */
export function offerTotalLine(rows: LineRow[], currency: string, taxRate: number, savedRate: number, included: boolean) {
  const t = offerSums(rows, taxRate, savedRate, included);
  return { label: t.noTax ? "Total · no tax" : "Total with tax", value: formatMinor(t.total, currency) };
}

export function OfferTotals({
  rows,
  currency,
  taxRate,
  savedRate = taxRate,
  included,
  fx,
  extra,
}: {
  rows: LineRow[];
  currency: string;
  taxRate: number;
  savedRate?: number;
  included: boolean;
  fx?: Fx;
  /** Ours only, in the shaded strip above the totals ("Our cost"). */
  extra?: [string, ReactNode];
}) {
  const { byRate, sum, tax, rates, noTax, total } = offerSums(rows, taxRate, savedRate, included);
  const main = fx && currency !== fx.main ? convertText(String(total / 100), currency, fx.main, fx) : null;
  const money = (minor: number) => <span className="tabular">{formatMinor(minor, currency)}</span>;
  const how = included ? "included" : "added";
  const taxLabel =
    rates.length > 1 ? (
      <>
        Tax · {how}
        <span className="block text-xs text-muted">{rates.map((r) => `${r}% on ${byRate.get(r)!.lines} item${byRate.get(r)!.lines === 1 ? "" : "s"}`).join(" · ")}</span>
      </>
    ) : (
      `Tax ${rates[0] ?? taxRate}% · ${how}`
    );
  // The one totals block (canvas "What changes, piece by piece"): our cost in its shaded strip above.
  return (
    <Totals
      ours={extra ? [{ label: extra[0], value: extra[1] }] : null}
      rows={[
        ...(noTax
          ? []
          : [
              { label: "Before tax", value: money(included ? sum - tax : sum) },
              { label: taxLabel, value: money(tax) },
            ]),
        { label: noTax ? "Total · no tax" : "Total with tax", value: money(total), big: true },
        ...(main
          ? [{ label: `In ${fx!.main}`, value: `≈ ${fx!.main} ${Number(main).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, quiet: true }]
          : []),
      ]}
    />
  );
}

/**
 * The offer's line columns (the view and the steps window's sheet): its currency in the price, its tax % for new lines.
 * Which item a line answers is kept on the line, not shown (design 18 Nov): copied lines keep it.
 */
export function offerColumns(lines: SupplierQuoteView["lines"], currency: string, taxRate: number, savedRate = taxRate): LineColumn[] {
  // Lines another spec can point at: the offer's main lines (not parts, not specs themselves).
  const mains = lines.filter((l) => !l.parentId && !l.alternativeOfId);
  const numberOf = (id: string) => lines.find((l) => l.id === id)?.no ?? "";

  // The currency is in the column's name ("Total CNY"), so the cells are plain numbers (design 18 Nov: it fits).
  const lineTotal = (v: LineValues) => {
    const p = Number((v.unitPrice ?? "").replace(/,/g, ""));
    const n = Number((v.quantity ?? "").replace(/,/g, ""));
    if (!Number.isFinite(p) || !Number.isFinite(n) || !p) return <Dash />;
    const t = plainAmount(Math.round(toMinor(p) * n));
    return v.alternativeOfId ? <span className="text-muted" title="Another spec: not in the total">({t})</span> : t;
  };
  // A line's tax % (design 18 Nov): on every line when the offer has tax; a line at its own % is marked.
  const rateOf = (v: LineValues) => lineRate(v.taxRate, taxRate, savedRate);
  const showTax = taxRate > 0 || lines.some((l) => lineRate(String(l.taxRate), taxRate, savedRate) !== taxRate);

  const columns: LineColumn[] = [
    {
      key: "description",
      label: "Description",
      width: "minmax(0,1fr)",
      input: "textarea",
      required: "Each item needs a description",
    },
    { key: "model", label: "Model / part no.", width: "5.5rem", input: "text", maxLength: 120, placeholder: "Model" },
    { key: "quantity", label: "Quantity", width: "4.25rem", input: "number", align: "right", initial: "1", required: "Enter a quantity" },
    { key: "unit", label: "Unit", width: "4.75rem", input: "unit", maxLength: 20, initial: (p) => (p ? "sets" : "pcs") },
    {
      key: "unitPrice",
      label: `Unit price ${currency}`,
      width: "6.5rem",
      input: "number",
      align: "right",
      placeholder: "0",
      format: (v) =>
        Number(v.unitPrice) ? (
          Number(v.unitPrice).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        ) : (
          <Dash />
        ),
    },
    ...(showTax
      ? [
          {
            key: "taxRate",
            label: "Tax",
            width: "4rem",
            input: "number" as const,
            align: "right" as const,
            initial: String(taxRate),
            phoneHidden: true,
            // On a phone a line's tax is said only when it has its own (the offer's % is said above the lines).
            summary: (v: LineValues) => (rateOf(v) === taxRate ? null : `Tax ${rateOf(v)}%`),
            format: (v: LineValues, row?: LineRow) => {
              if (row?.parentKey && !Number(v.unitPrice)) return <Dash />;
              const r = rateOf(v);
              return r === taxRate ? (
                <span className="text-text-2">{r}%</span>
              ) : (
                <span className="font-bold text-text" title="Its own tax %">
                  <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-action align-middle" />
                  {r}%<span className="sr-only"> (its own)</span>
                </span>
              );
            },
          },
        ]
      : []),
    ...(mains.length > 1 || lines.some((l) => l.alternativeOfId)
      ? [
          {
            key: "alternativeOfId",
            label: "Alternative to",
            width: "6.5rem",
            input: "select" as const,
            options: [{ value: "", label: "—" }, ...mains.map((l) => ({ value: l.id, label: `${l.no} ${l.description.split("\n")[0]!.slice(0, 30)}` }))],
            sheetChoices: [{ value: "", text: "" }, ...mains.map((l) => ({ value: l.id, text: l.no }))],
            phoneHidden: true,
            format: (v: LineValues) =>
              v.alternativeOfId ? (
                <Badge size="sm" tone="warn" title="Another spec of that item: a choice, left out of the total">
                  of {numberOf(v.alternativeOfId)}
                </Badge>
              ) : (
                <Dash />
              ),
          },
        ]
      : []),
    { key: "total", label: `Amount ${currency}`, width: "7rem", align: "right", format: lineTotal },
  ];
  return columns;
}

/* ---------------------------------------------------------------- the offer's page: a box per part */
