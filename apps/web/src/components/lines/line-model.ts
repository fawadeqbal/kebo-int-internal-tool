import { type ReactNode } from "react";
import {
} from "lucide-react";
import { type PastedItem } from "@/components/lines/paste-list";

/* ---------------------------------------------------------------- types */

export type LineValues = Record<string, string>;

export { UNITS } from "./units";
export const OTHER_UNIT = "__other__";
/** Picked from a list (no typing into the cell). */
export const isChoice = (c: LineColumn) => c.input === "select" || c.input === "unit";

/** One row as the table shows it, in display order (parts right after their line). */
export interface LineRow {
  key: string;
  parentKey: string | null;
  values: LineValues;
  /** Shown after the description (e.g. "Priced", "In R1"). */
  badge?: ReactNode;
}

export interface LineColumn {
  key: string;
  label: string;
  /** CSS grid track, e.g. "minmax(0,1fr)" or "6rem". */
  width: string;
  align?: "right";
  /** How it is typed: a growing text box (description), a number, a short text or a choice. Without `input` it is shown only. */
  input?: "textarea" | "number" | "text" | "select" | "unit";
  options?: { value: string; label: string }[];
  placeholder?: string;
  maxLength?: number;
  /** The value for a new row (unit "pcs", tax "0"). */
  initial?: string | ((parentKey: string | null) => string);
  /** How a saved row shows the value. */
  format?: (values: LineValues, row: LineRow) => ReactNode;
  /** Must be filled in before a row is added or saved. */
  required?: string;
  /** Hidden on phones in saved rows (shown when the row is opened). */
  phoneHidden?: boolean;
  /** Ours only (our cost, the margin): shaded in a read-only sheet. */
  shade?: boolean;
  /** In a phone row's grey line: what to say (null: leave it out); without it, "Label value". */
  summary?: (values: LineValues, row?: LineRow) => ReactNode | null;
  /** A choice column in an Excel file: each value as written there (by default each option's label). */
  sheetChoices?: { value: string; text: string }[];
}

/** What a change returned: done, or a message; `reasonChoices` when the change needs a reason first. */
export type LineResult = { ok: true; keys?: string[] } | { ok: false; message: string; reasonChoices?: string[] };

export type LineMove = "up" | "down" | "indent" | "outdent";

/** A row to add: its values, and (for a pasted list) which earlier new row it is a part of. */
export interface NewLine {
  values: LineValues;
  partOf: number | null;
}

export interface LineTableProps {
  rows: LineRow[];
  columns: LineColumn[];
  /** "line" / "item": used in labels ("Add a line", "Remove line 2.1"). */
  noun?: string;
  /** Lines to add after `afterKey` (or at the end), at that row's level or as parts of `parentKey`. */
  onAdd: (lines: NewLine[], at: { afterKey: string | null; parentKey: string | null }, reason?: string) => Promise<LineResult>;
  onEdit: (key: string, values: LineValues, reason?: string) => Promise<LineResult>;
  onRemove: (key: string, reason?: string) => Promise<LineResult>;
  onMove: (key: string, to: LineMove, reason?: string) => Promise<LineResult>;
  /** Shown only (a sent quotation, someone else's deal). */
  readOnly?: boolean;
  /** Totals and anything else under the table (stays in view while scrolling on a wide screen). */
  footer?: ReactNode;
  /** Shown when there are no rows yet. */
  empty?: ReactNode;
  /** Shown in the toolbar (e.g. "Copy lines from another supplier"). */
  tools?: ReactNode;
  /** Error from the surrounding form (e.g. "Enter a quantity"). */
  error?: string;
  /** No parts (charges): one level only. */
  flat?: boolean;
  /**
   * The Excel button: export the lines, and (when lines can be added here and
   * `upload` is not false) download a template and upload a filled one. An
   * upload only adds lines, after a look at them; it never changes the ones here.
   */
  sheet?: { name: string; upload?: boolean; templateRows?: { no: string; values: LineValues }[] };
  /** Lines that look the same (description and model) are tagged "Same as 1?" — nothing is removed. */
  duplicates?: boolean;
  /**
   * In a window, the list takes the rest of it (design 18 Nov): on a laptop the lines scroll inside the box, the
   * tools above and the column names staying on top; on a phone Add and the count stay on top as the window scrolls.
   */
  fill?: boolean;
  /** "+ Part" on each line (on by default); off, adding a part is in the line's ⋯ menu (a narrow table, design 18 Nov). */
  partButton?: boolean;
  /**
   * On a phone (design "Items on a small phone"): the other ways in, in ⋯ beside + and on an empty list (Copy the
   * customer's items…). The laptop shows `tools`.
   */
  ways?: LineWay[];
  /** On a phone: after the count in the quiet line above the items ("CNY · 13% tax added"). */
  caption?: ReactNode;
  /** On a phone: one line at the top of the items (More opens the rest). */
  notice?: ReactNode;
  /** On a phone: one quiet line at the end of the items, with its button, only when it is true. */
  suggest?: { text: ReactNode; label: string; onSelect: () => void } | null;
  /** On a phone: the big total, in the window's footer beside Save; a tap there shows `footer` (every total). */
  total?: { label: string; value: ReactNode } | null;
}

/** Another way to bring items in (on a phone, in ⋯ and on an empty list). */
export interface LineWay {
  key: string;
  label: string;
  icon?: ReactNode;
  /** A word on the right ("11"). */
  note?: string;
  onSelect: () => void;
}

/* ---------------------------------------------------------------- helpers */

/** "a line", "an item". */
export const an = (noun: string) => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;

export const blockEnd = (rows: LineRow[], i: number) => {
  let j = i + 1;
  if (!rows[i]!.parentKey) while (j < rows.length && rows[j]!.parentKey === rows[i]!.key) j++;
  return j;
};
export const lineAbove = (rows: LineRow[], i: number) => {
  for (let j = i - 1; j >= 0; j--) if (!rows[j]!.parentKey) return rows[j]!;
  return null;
};
export const hasParts = (rows: LineRow[], key: string) => rows.some((r) => r.parentKey === key);
export const canIndent = (rows: LineRow[], i: number) => !rows[i]!.parentKey && !hasParts(rows, rows[i]!.key) && !!lineAbove(rows, i);

/** A pasted item as values for these columns (description, model, quantity, unit when the table has them). */
export const pastedValues = (p: PastedItem, columns: LineColumn[], parentKey: string | null): LineValues => {
  const v = initialValues(columns, parentKey);
  for (const k of ["description", "model", "quantity", "unit"] as const) if (k in v && p[k]) v[k] = p[k];
  // A target price column (the customer's items), as the Excel upload keeps it.
  if ("targetPrice" in v && p.price) v.targetPrice = p.price;
  return v;
};

export function initialValues(columns: LineColumn[], parentKey: string | null): LineValues {
  const v: LineValues = {};
  for (const c of columns) if (c.input) v[c.key] = typeof c.initial === "function" ? c.initial(parentKey) : (c.initial ?? "");
  return v;
}

export const initialOf = (c: LineColumn, parentKey: string | null) => (typeof c.initial === "function" ? c.initial(parentKey) : (c.initial ?? ""));
/** Nothing typed yet (only the starting values, such as the unit). */
export const isBlank = (v: LineValues, columns: LineColumn[], parentKey: string | null = null) =>
  columns.every((c) => !c.input || c.input === "select" || !(v[c.key] ?? "").trim() || v[c.key] === initialOf(c, parentKey));

/** How a pasted list will be numbered: 1, 1.1, 1.2, 2 … (a part before any line is a line). */
export const pastedNumbers = (items: PastedItem[]) => {
  let top = 0;
  let sub = 0;
  return items.map((p) => {
    if (p.part && top > 0) return `${top}.${++sub}`;
    sub = 0;
    return String(++top);
  });
};

export const missing = (v: LineValues, columns: LineColumn[]) => columns.find((c) => c.required && !v[c.key]?.trim());

/** "3 items, 2 parts". */
export const countWords = (rows: LineRow[], noun: string) => {
  const parts = rows.filter((r) => r.parentKey).length;
  const lines = rows.length - parts;
  return [`${lines} ${noun}${lines === 1 ? "" : "s"}`, parts ? `${parts} part${parts === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
};

/** Two lines are "the same" for the duplicate tag: the same description (first line, any case and spacing), and the same model when both have one. */
export const norm = (x: string | undefined) => (x ?? "").trim().toLowerCase().replace(/\s+/g, " ");
export const same = (a: LineValues, b: LineValues) => {
  const d = norm((a.description ?? "").split("\n")[0]);
  if (!d || d !== norm((b.description ?? "").split("\n")[0])) return false;
  const ma = norm(a.model);
  const mb = norm(b.model);
  return !ma || !mb || ma === mb;
};
/** For each line that looks like an earlier one, that line's number ("1", "2.1"). */
export function sameAs(rows: { key: string; values: LineValues }[], numbers: string[]): Map<string, string> {
  const out = new Map<string, string>();
  rows.forEach((r, i) => {
    const j = rows.slice(0, i).findIndex((x) => same(x.values, r.values));
    if (j >= 0) out.set(r.key, numbers[j]!);
  });
  return out;
}

/* ---------------------------------------------------------------- the table */

/** Column names that stay on top while the lines scroll under them (a list filling a window). */
export const STICKY_HEAD = "md:sticky md:top-0 md:z-[3] md:shadow-[inset_0_-1px_0_var(--color-line)]";

export type Pending = { run: (reason: string) => Promise<LineResult>; message: string; choices: string[] };
export type Removed = { label: string; lines: NewLine[]; at: { afterKey: string | null; parentKey: string | null }; /** More removed together (ticked rows), put back in order. */ more?: { lines: NewLine[]; at: { afterKey: string | null; parentKey: string | null } }[] };
/** Something that can be done to a row; `short` is the toolbar's label, `hint` its key. */
export type RowActionKey = "below" | "part" | "edit" | "out" | "in" | "up" | "down" | "dup" | "pick" | "del";
/** `note`: shown on the right in a phone's sheet too ("2.3", the number a new part gets). */
export type RowAction = { key: RowActionKey; icon: ReactNode; label: string; short: string; hint?: string; note?: string; disabled?: boolean; danger?: boolean };


/** The line before row i at the same level (for putting a removed line back). */
export function lineBefore(rows: LineRow[], i: number) {
  for (let j = i - 1; j >= 0; j--) if (!rows[j]!.parentKey) return rows[j]!;
  return null;
}
