import { PART_RULE_DAYS, percentText, type TermPart, type TermsSide } from "@kebo/shared";

/*
 * The terms' parts and numbers as the forms hold them (the payment's installments, whole numbers typed in boxes):
 * plain functions, no React, so the models and a server can use them. Their fields are in terms-fields.tsx.
 */

const newKey = () => Math.random().toString(36).slice(2);
/** "2,881.80" → 2881.8; NaN when it is not a number. */
export const typedNumber = (v: string) => (v.trim() ? Number(v.replace(/,/g, "").trim()) : NaN);

/* ---------------------------------------------------------------- the payment's parts */

/** One part as the form holds it while it is typed. */
export interface PartRow {
  key: string;
  label: string;
  /** Its share of the total, as typed ("30"). */
  share: string;
  rule: string;
  /** Its days, for the rules that take them. */
  days: string;
  /** Its amount as typed, where the total is known (kept so typing is not rounded under the cursor; the share is what is saved). */
  amount?: string;
}

/** A usual payment to start from ("30% now · 70% before shipment"). */
export interface PartsPreset {
  label: string;
  parts: { name: string; share: number; rule: string; days?: number }[];
}

export const partRows = (parts: TermPart[]): PartRow[] =>
  parts.map((p) => ({
    key: newKey(),
    label: p.label,
    share: percentText(p.percent),
    rule: p.rule,
    days: p.days === null ? "" : String(p.days),
  }));

/** The parts as the API takes them: a rule that takes no days sends none. */
export const partsPayload = (rows: PartRow[], side: TermsSide) =>
  rows.map((r) => ({
    label: r.label.trim(),
    percent: r.share.trim(),
    rule: r.rule,
    ...(PART_RULE_DAYS[side][r.rule] !== undefined ? { days: r.days.trim() } : {}),
  }));

/** The shares added up (a share that is not a number counts 0). */
export const sharesOf = (rows: PartRow[]) =>
  Math.round(rows.reduce((t, r) => t + (Number.isFinite(typedNumber(r.share)) ? typedNumber(r.share) : 0), 0) * 100) / 100;

/** The rows as parts, for their words and the checks: the ones with a share. */
export const rowsAsParts = (rows: PartRow[]): TermPart[] =>
  rows.flatMap((r) => {
    const n = typedNumber(r.share);
    return Number.isFinite(n) && n > 0
      ? [{ label: r.label, percent: n, rule: r.rule, days: r.days.trim() ? Number(r.days) || 0 : null }]
      : [];
  });

/** What stops the parts from being saved, in a sentence (null: nothing). */
export function partsProblem(rows: PartRow[]): string | null {
  if (!rows.length) return "Add an installment.";
  if (rows.some((r) => !r.label.trim())) return "Name each installment.";
  if (rows.some((r) => !(typedNumber(r.share) > 0 && typedNumber(r.share) <= 100))) return "Give each installment a percentage above 0%.";
  const sum = sharesOf(rows);
  if (Math.abs(sum - 100) >= 0.005)
    return `The installments must add up to 100%: ${percentText(Math.abs(100 - sum))}% ${sum < 100 ? "not allocated" : "over-allocated"}.`;
  return null;
}

/** A whole number typed in a box, for the API: "" stays empty (none), else the number. */
export const wholeOrNull = (v: string) => (v.trim() === "" ? null : v.trim());
/** A whole number typed in a box, for the checks: null when empty or not a number. */
export const wholeOf = (v: string) => {
  const n = typedNumber(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};
