"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  IndentDecrease,
  IndentIncrease,
  ListPlus,
  Pencil,
  Plus,
  SquareCheck,
  Trash2,
} from "lucide-react";
import { lineNumbers } from "@kebo/shared";
import { parseList, type PastedItem } from "@/components/lines/paste-list";
import { useIsPhone } from "@/components/common/floating";
import { useSheetPicker } from "@/components/sheets/excel-menu";
import { useExcelAllowed } from "@/components/common/features";
import { linesFromSheet, type SheetLines } from "@/components/sheets/line-sheets";
import type { ReadSheet } from "@/lib/sheet-spec";
import { lineNeeds, linePhoneParts, phonePriceColumn, type LineWindowThen } from "./phone-lines";
import { useFooterSlot } from "@/components/common/panel";
import { type LineValues, isChoice, type LineRow, type LineColumn, type LineResult, type LineMove, type NewLine, type LineTableProps, an, blockEnd, lineAbove, canIndent, pastedValues, initialValues, isBlank, missing, same, sameAs, type Pending, type Removed, type RowActionKey, type RowAction, lineBefore } from "./line-model";

/** Everything the line table knows and does: its state, its handlers and what it works out; its views draw it. */
export function useLineTable({
  rows,
  columns,
  noun = "line",
  onAdd,
  onEdit,
  onRemove,
  onMove,
  readOnly,
  footer,
  empty,
  tools,
  error,
  flat,
  sheet,
  duplicates = false,
  fill = false,
  partButton = true,
  ways = [],
  caption,
  notice,
  suggest,
  total,
}: LineTableProps) {
  const numbers = useMemo(() => lineNumbers(rows.map((r) => ({ key: r.key, parentKey: r.parentKey }))), [rows]);
  const dupOf = useMemo(() => (duplicates ? sameAs(rows, numbers) : new Map<string, string>()), [duplicates, rows, numbers]);
  /** "Same as 1?" for values not yet added (pasted or from a file): against the lines here, then those before it in the list. */
  const dupLabel = (values: LineValues, earlier: { no: string; values: LineValues }[] = []) => {
    if (!duplicates) return null;
    const i = rows.findIndex((r) => same(r.values, values));
    if (i >= 0) return `Same as ${numbers[i]}?`;
    const e = earlier.find((x) => same(x.values, values));
    return e ? `Same as new ${e.no}?` : null;
  };
  const editable = columns.filter((c) => c.input);

  // Adding: where the entry row is (at the end, or under a line), and what is typed in it.
  const [entryAt, setEntryAt] = useState<{ afterKey: string | null; parentKey: string | null }>({ afterKey: null, parentKey: null });
  const [entry, setEntry] = useState<LineValues>(() => initialValues(columns, null));
  const [adding, setAdding] = useState<LineValues[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), [setMenu]);
  /** A row's actions opened by a right-click (or the menu key), where the pointer was. */
  const [ctx, setCtx] = useState<{ row: string; x: number; y: number } | null>(null);
  const closeCtx = useCallback(() => setCtx(null), [setCtx]);
  const ctxAnchor = useCallback(
    () =>
      ctx
        ? ({
            getBoundingClientRect: () => new DOMRect(ctx.x, ctx.y, 0, 0),
            contains: () => false,
            focus: () => gridRef.current?.focus({ preventScroll: true }),
          } as unknown as HTMLElement)
        : null,
    [ctx],
  );
  const menuId = useId().replace(/:/g, "");
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [offer, setOffer] = useState<{ before: string; items: PastedItem[] } | null>(null);
  const [fromFile, setFromFile] = useState<{ file: string; read: SheetLines } | null>(null);
  const focusNext = useRef<string | null>(null);
  /** Tab pressed while the line above was still being saved: it becomes a part once it is. */
  const partNext = useRef(false);
  const cells = useRef(new Map<string, HTMLElement>());
  // Ticked lines (design rules 18 Nov): the dark bar above acts on them all.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const phone = useIsPhone();
  const [askDelete, setAskDelete] = useState(false);
  const togglePick = (key: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    const el = cells.current.get(target);
    if (!el) return;
    el.focus();
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) el.setSelectionRange(el.value.length, el.value.length);
  });
  const focus = (cell: string) => {
    focusNext.current = cell;
  };
  const ref = (cell: string) => (el: HTMLElement | null) => {
    if (el) cells.current.set(cell, el);
    else cells.current.delete(cell);
  };

  /** Runs a change; when it needs a reason, asks and runs it again with the answer. `done` runs once it went through. */
  const run = async (
    key: string,
    fn: (reason?: string) => Promise<LineResult>,
    done?: (r: LineResult & { ok: true }) => void,
    reason?: string,
  ): Promise<LineResult> => {
    setBusy(key);
    setMessage(null);
    const r = await fn(reason);
    setBusy(null);
    if (!r.ok && r.reasonChoices) {
      setPending({ run: (why) => run(key, fn, done, why), message: r.message, choices: r.reasonChoices });
      return r;
    }
    setPending(null);
    if (r.ok) done?.(r);
    else setMessage(r.message);
    return r;
  };

  /* ---------- adding */

  const parentLabel = (parentKey: string | null) => (parentKey ? numbers[rows.findIndex((r) => r.key === parentKey)] : null);
  const entryCell = (k: string) => `entry:${k}`;

  const add = async (lines: NewLine[], at = entryAt) => {
    setAdding((a) => [...a, ...lines.map((l) => l.values)]);
    const r = await run(
      "entry",
      (reason) => onAdd(lines, at, reason),
      (ok) => {
        // The new row may move under what was just added: keep the cursor in it.
        focus(entryCell(editable[0]!.key));
        // Keep adding right after what was just added (at the same level).
        const last = ok.keys?.[ok.keys.length - 1];
        if (last && partNext.current && !at.parentKey && lines.length === 1) {
          partNext.current = false;
          setEntryAt({ afterKey: last, parentKey: last });
        } else if (last && (at.afterKey !== null || at.parentKey !== null)) setEntryAt({ afterKey: last, parentKey: at.parentKey });
      },
    );
    setAdding((a) => a.slice(lines.length));
    return r;
  };

  const submitEntry = async () => {
    const lack = missing(entry, columns);
    if (lack) {
      setMessage(lack.required!);
      focus(entryCell(lack.key));
      return;
    }
    const values = entry;
    setEntry(initialValues(columns, entryAt.parentKey));
    focus(entryCell(editable[0]!.key));
    const r = await add([{ values, partOf: null }]);
    if (!r.ok) setEntry(values); // nothing lost: put it back to fix
  };

  /** The thin "+ Add line" under the sheet: adds what is typed in the new row, else takes the cursor there. */
  const addLine = () => {
    if (!isBlank(entry, columns, entryAt.parentKey)) return void submitEntry();
    const first = entryCell(editable[0]!.key);
    if (entryAt.afterKey || entryAt.parentKey) {
      setEntryAt({ afterKey: null, parentKey: null });
      focus(first);
      return;
    }
    const el = cells.current.get(first);
    el?.focus();
    el?.scrollIntoView?.({ block: "nearest" });
  };

  const toPart = (on: boolean) => {
    if (flat) return;
    if (on) {
      const at = entryAt.afterKey ? rows.findIndex((r) => r.key === entryAt.afterKey) : rows.length;
      const above = lineAbove(rows, at === rows.length ? rows.length : at + 1);
      if (!above) return;
      setEntryAt({ afterKey: entryAt.afterKey, parentKey: above.key });
      setEntry((v) => ({
        ...v,
        ...Object.fromEntries(
          columns
            .filter((c) => typeof c.initial === "function")
            .map((c) => [c.key, (c.initial as (p: string | null) => string)(above.key)]),
        ),
      }));
    } else setEntryAt({ afterKey: entryAt.afterKey, parentKey: null });
  };

  const entryKey = (e: KeyboardEvent<HTMLElement>, col: LineColumn) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (isBlank(entry, columns, entryAt.parentKey)) {
        // Enter on an empty part row goes back to whole lines, like a bulleted list.
        if (entryAt.parentKey) toPart(false);
        return;
      }
      void submitEntry();
    } else if (e.key === "Tab" && col.input === "textarea" && !entry[col.key]) {
      if (!e.shiftKey && !entryAt.parentKey && adding.length > 0 && !flat) {
        // The line above is still being saved: make this a part of it once it is.
        e.preventDefault();
        partNext.current = true;
      } else if (!e.shiftKey && !entryAt.parentKey && lineAbove(rows, rows.length) !== null) {
        e.preventDefault();
        toPart(true);
      } else if (e.shiftKey && entryAt.parentKey) {
        e.preventDefault();
        toPart(false);
      }
    } else if (e.altKey && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault();
      toPart(e.key === "ArrowRight");
    } else if (e.key === "Escape" && (entryAt.afterKey || entryAt.parentKey)) {
      e.stopPropagation();
      setEntryAt({ afterKey: null, parentKey: null });
    }
  };

  const entryPaste = (e: ClipboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const text = e.clipboardData.getData("text/plain");
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2 && !text.includes("\t")) return;
    const items = parseList(text);
    if (!items.length) return;
    if (text.includes("\t")) {
      e.preventDefault();
      void addPasted(items);
    } else setOffer({ before: entry.description ?? "", items });
  };

  /** Adds the good rows of an uploaded file at the end (a part whose line was left out is left out too). */
  const addFromFile = async (read: SheetLines) => {
    const good = read.lines.filter((l) => !l.problem);
    const index = new Map<number, number>();
    good.forEach((l, n) => index.set(read.lines.indexOf(l), n));
    const lines: NewLine[] = good.map((l) => ({ values: l.values, partOf: l.partOf === null ? null : (index.get(l.partOf) ?? null) }));
    const r = await add(lines, { afterKey: null, parentKey: null });
    if (r.ok) setFromFile(null);
  };

  const addPasted = async (items: PastedItem[]) => {
    const under = entryAt.parentKey;
    const lines: NewLine[] = [];
    let lastTop: number | null = null;
    for (const p of items) {
      const partOf = !under && p.part && lastTop !== null ? lastTop : null;
      lines.push({ values: pastedValues(p, columns, under ?? (partOf !== null ? "part" : null)), partOf });
      if (partOf === null) lastTop = lines.length - 1;
    }
    const r = await add(lines);
    if (r.ok) {
      setPasteOpen(false);
      setPasteText("");
      setOffer(null);
      setEntry(initialValues(columns, under));
    }
  };

  /* ---------- the grid: one cell selected, typed into like a spreadsheet */

  const [sel, setSel] = useState<{ row: string; col: string } | null>(null);
  /** The cell being typed into (a saved row's cell; the new row's cells are always open). */
  const [cell, setCellState] = useState<{ row: string; col: string; value: string } | null>(null);
  // The same, read when it is saved: a blur right after Enter must not save it twice.
  const open = useRef<typeof cell>(null);
  const setCell = (v: typeof cell | ((x: typeof cell) => typeof cell)) => {
    const next = typeof v === "function" ? v(open.current) : v;
    open.current = next;
    setCellState(next);
  };
  /** What a cell shows while its change is being saved. */
  const [shown, setShown] = useState<Map<string, string>>(new Map());
  const gridRef = useRef<HTMLDivElement>(null);
  const cellId = (row: string, col: string) => `${row}:${col}`;
  const ctxRow = ctx ? (rows.find((x) => x.key === ctx.row) ?? null) : null;

  const q = query.trim().toLowerCase();
  const matches = (r: LineRow) => !q || Object.values(r.values).some((v) => v.toLowerCase().includes(q));
  const visible = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => {
      if (q) return matches(r) || rows.some((p) => p.parentKey === r.key && matches(p));
      return !(r.parentKey && folded.has(r.parentKey));
    });
  const anyParts = rows.some((r) => r.parentKey);
  /** Lines can come from an Excel file here (a template, then the filled file). */
  const canUpload = !!sheet && !readOnly && sheet.upload !== false;
  const excelAllowed = useExcelAllowed();
  /** A filled file's rows, shown to check before anything is added. */
  const uploadLines = (read: ReadSheet, file: string) => {
    setPasteOpen(false);
    setFromFile({ file, read: linesFromSheet(read, { columns, flat, initial: (p) => initialValues(columns, p) }) });
  };
  // On a phone the file is picked from "More ways to add" (no Excel button there).
  const phonePicker = useSheetPicker(canUpload ? uploadLines : undefined);
  const entryIndex = entryAt.afterKey ? rows.findIndex((r) => r.key === entryAt.afterKey) : -1;
  // An inline new row goes after its line (and the line's parts when it adds whole lines).
  const anchor = entryIndex < 0 ? null : entryAt.parentKey ? entryIndex : blockEnd(rows, entryIndex) - 1;
  // Hidden by a search or folded parts: the new row shows at the end instead.
  const entryAfter = anchor !== null && visible.some((v) => v.i === anchor) ? anchor : null;
  const inline = entryAfter !== null;
  const rowLabel = (i: number) => `${rows[i]!.parentKey ? "Part" : noun[0]!.toUpperCase() + noun.slice(1)} ${numbers[i]}`;

  /** Rows in the order the grid shows them, the new row included. */
  const order: string[] = [];
  for (const { r, i } of visible) {
    order.push(r.key);
    if (entryAfter === i) order.push("entry");
  }
  if (!readOnly && entryAfter === null) order.push("entry");

  const valueOf = (row: LineRow, col: string) => shown.get(cellId(row.key, col)) ?? row.values[col] ?? "";

  /** Puts the keyboard on the grid (or on the new row's box) for the selected cell. */
  const select = (row: string, col: string) => {
    setSel({ row, col });
    const c = columns.find((x) => x.key === col);
    if (row === "entry" && c?.input) focus(entryCell(col));
    else requestAnimationFrame(() => gridRef.current?.focus({ preventScroll: true }));
  };

  const step = (from: { row: string; col: string }, dir: "up" | "down" | "left" | "right" | "next" | "prev") => {
    const ri = order.indexOf(from.row);
    const ci = columns.findIndex((c) => c.key === from.col);
    let r = ri;
    let c = ci;
    if (dir === "up") r = Math.max(0, ri - 1);
    else if (dir === "down") r = Math.min(order.length - 1, ri + 1);
    else if (dir === "left") c = Math.max(0, ci - 1);
    else if (dir === "right") c = Math.min(columns.length - 1, ci + 1);
    else if (dir === "next") {
      if (ci < columns.length - 1) c = ci + 1;
      else if (ri < order.length - 1) [r, c] = [ri + 1, 0];
    } else if (dir === "prev") {
      if (ci > 0) c = ci - 1;
      else if (ri > 0) [r, c] = [ri - 1, columns.length - 1];
    }
    if (order[r] === undefined) return;
    select(order[r]!, columns[c]!.key);
  };

  /** Start typing into a saved cell: with what it holds, or with the key pressed (which replaces it). */
  const edit = (rowKey: string, colKey: string, typed?: string) => {
    if (readOnly) return;
    const row = rows.find((r) => r.key === rowKey);
    const col = columns.find((c) => c.key === colKey);
    if (!row || !col?.input) return;
    setMenu(null);
    setSel({ row: rowKey, col: colKey });
    setCell({ row: rowKey, col: colKey, value: typed ?? valueOf(row, colKey) });
    focus(cellId(rowKey, colKey));
  };

  /** Save one cell (only if it changed); it shows the new value while saving. */
  const saveValue = (rowKey: string, colKey: string, value: string) => {
    const row = rows.find((r) => r.key === rowKey);
    const col = columns.find((x) => x.key === colKey);
    if (!row || !col || value === (row.values[colKey] ?? "")) return;
    if (col.required && !value.trim()) {
      setMessage(col.required);
      return;
    }
    const id = cellId(rowKey, colKey);
    setShown((m) => new Map(m).set(id, value));
    void run(rowKey, (reason) => onEdit(rowKey, { [colKey]: value }, reason)).then(() =>
      setShown((m) => {
        const n = new Map(m);
        n.delete(id);
        return n;
      }),
    );
  };


  /** Save the cell being typed into, then move. */
  const commit = (move?: "down" | "up" | "next" | "prev") => {
    const c = open.current;
    if (!c) return;
    open.current = null;
    setCell(null);
    if (move) step(c, move);
    else requestAnimationFrame(() => gridRef.current?.focus({ preventScroll: true }));
    saveValue(c.row, c.col, c.value);
  };

  const cellKeyDown = (e: KeyboardEvent<HTMLElement>, col: LineColumn) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      commit("down");
    } else if (e.key === "Tab") {
      e.preventDefault();
      commit(e.shiftKey ? "prev" : "next");
    } else if (e.key === "Escape") {
      // Esc cancels the cell, not the window around the grid (review 24 Nov: it closed the whole window).
      e.preventDefault();
      e.stopPropagation();
      open.current = null;
      setCell(null);
      requestAnimationFrame(() => gridRef.current?.focus({ preventScroll: true }));
    } else if (col.input !== "textarea" && !isChoice(col) && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      commit(e.key === "ArrowUp" ? "up" : "down");
    }
  };

  /** Keys on the grid when a cell is selected but not being typed into. */
  const gridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!sel || cell || sel.row === "entry" || e.target !== gridRef.current) return;
    const col = columns.find((c) => c.key === sel.col);
    const row = rows.find((r) => r.key === sel.row);
    if (!col || !row) return;
    const k = e.key;
    const i = rows.indexOf(row);
    const mod = e.ctrlKey || e.metaKey;
    // Row actions, with the keys spreadsheets use.
    if (!readOnly) {
      const siblings = rows.filter((x) => x.parentKey === row.parentKey);
      const at = siblings.indexOf(row);
      if (mod && k === "Enter") {
        e.preventDefault();
        insertBelow(row);
        return;
      }
      if (e.altKey && e.shiftKey && (k === "ArrowRight" || k === "ArrowLeft")) {
        e.preventDefault();
        if (flat) return;
        if (k === "ArrowRight" && canIndent(rows, i)) void move(row, "indent");
        else if (k === "ArrowLeft" && row.parentKey) void move(row, "outdent");
        return;
      }
      if (e.altKey && !e.shiftKey && (k === "ArrowUp" || k === "ArrowDown")) {
        e.preventDefault();
        if (k === "ArrowUp" ? at > 0 : at < siblings.length - 1) void move(row, k === "ArrowUp" ? "up" : "down");
        return;
      }
      if (mod && k.toLowerCase() === "d") {
        e.preventDefault();
        void duplicate(row);
        return;
      }
      if (mod && (k === "Delete" || k === "Backspace" || k === "-")) {
        e.preventDefault();
        void remove(row, i);
        return;
      }
      if (k === "ContextMenu" || (e.shiftKey && k === "F10")) {
        e.preventDefault();
        const box = gridRef.current?.querySelector(`[data-cell="${CSS.escape(cellId(row.key, col.key))}"]`)?.getBoundingClientRect();
        setCtx({ row: row.key, x: box ? box.left + 12 : 0, y: box ? box.bottom : 0 });
        return;
      }
    }
    if (k === "ArrowUp" || k === "ArrowDown" || k === "ArrowLeft" || k === "ArrowRight") {
      e.preventDefault();
      step(sel, k === "ArrowUp" ? "up" : k === "ArrowDown" ? "down" : k === "ArrowLeft" ? "left" : "right");
    } else if (k === "Tab") {
      e.preventDefault();
      step(sel, e.shiftKey ? "prev" : "next");
    } else if (k === "Enter" || k === "F2") {
      e.preventDefault();
      edit(sel.row, sel.col);
    } else if ((k === "Delete" || k === "Backspace") && col.input && !isChoice(col)) {
      e.preventDefault();
      if (valueOf(row, col.key)) saveValue(row.key, col.key, "");
    } else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "c") {
      e.preventDefault();
      void navigator.clipboard?.writeText(valueOf(row, col.key));
    } else if (k === "Escape") {
      // The first Esc lets go of the cell; the next one (nothing chosen) is the window's.
      e.stopPropagation();
      setSel(null);
    } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && col.input && !isChoice(col)) {
      // Typing on a selected cell replaces what it holds, like a spreadsheet.
      e.preventDefault();
      edit(sel.row, sel.col, k);
    } else if ((k === "Process" || e.nativeEvent.isComposing) && col.input && !isChoice(col)) {
      // Typing Chinese (an input method): the cell opens for typing, so what is typed goes into it (a name in
      // Chinese, 25 Nov 2026). Not prevented: the input method carries on in the cell's box.
      edit(sel.row, sel.col);
    }
  };

  /** What putting a row back needs: its lines (with its parts) and where it was. */
  const removedOf = (row: LineRow, i: number): Removed => {
    const block = [row, ...rows.filter((r) => r.parentKey === row.key)];
    const before = rows[i - 1];
    return {
      label: `${noun} ${numbers[i]}${block.length > 1 ? ` and its ${block.length - 1} part${block.length === 2 ? "" : "s"}` : ""}`,
      lines: block.map((b, n) => ({ values: b.values, partOf: n === 0 ? null : 0 })),
      at: row.parentKey
        ? { afterKey: before && before.key !== row.parentKey ? before.key : row.parentKey, parentKey: row.parentKey }
        : { afterKey: lineBefore(rows, i)?.key ?? null, parentKey: null },
    };
  };
  const remove = async (row: LineRow, i: number) => {
    setMenu(null);
    setCtx(null);
    const removedRow = removedOf(row, i);
    await run(
      row.key,
      (reason) => onRemove(row.key, reason),
      () => {
        setCell((c) => (c?.row === row.key ? null : c));
        setSel((s) => (s?.row === row.key ? null : s));
        setRemoved(removedRow);
      },
    );
  };

  const undo = async () => {
    if (!removed) return;
    const { lines, at, more = [] } = removed;
    setRemoved(null);
    // The first line has no line before it to go after: it comes back at the end. Several: in their order.
    for (const b of [{ lines, at }, ...more]) {
      const res = await run("entry", (reason) => onAdd(b.lines, b.at, reason));
      if (!res.ok) break;
    }
  };

  const backToGrid = () => requestAnimationFrame(() => gridRef.current?.focus({ preventScroll: true }));

  const move = async (row: LineRow, to: LineMove) => {
    setMenu(null);
    setCtx(null);
    await run(row.key, (reason) => onMove(row.key, to, reason));
    backToGrid();
  };

  const duplicate = async (row: LineRow) => {
    setMenu(null);
    setCtx(null);
    await run(row.key, (reason) => onAdd([{ values: row.values, partOf: null }], { afterKey: row.key, parentKey: row.parentKey }, reason));
    backToGrid();
  };

  /** Opens the new row right under this one (after its parts), at its level. */
  const insertBelow = (row: LineRow) => {
    setMenu(null);
    setCtx(null);
    setEntryAt({ afterKey: row.key, parentKey: row.parentKey });
    setEntry(initialValues(columns, row.parentKey));
    focus(entryCell(editable[0]!.key));
  };

  /** Opens the new row as the next part of this line. */
  const addPartTo = (row: LineRow) => {
    setMenu(null);
    setCtx(null);
    const lastPart = [...rows].reverse().find((x) => x.parentKey === row.key);
    setEntryAt({ afterKey: lastPart?.key ?? row.key, parentKey: row.key });
    setEntry(initialValues(columns, row.key));
    focus(entryCell(editable[0]!.key));
  };

  /* ---------- ticked lines: one action for them all, in the order that keeps them together */

  const pickedRows = rows.filter((r) => picked.has(r.key));
  const bulk = async (what: "in" | "out" | "up" | "down" | "dup") => {
    const list = what === "down" ? [...pickedRows].reverse() : pickedRows;
    for (const r of list) {
      if ((what === "in" && r.parentKey) || (what === "out" && !r.parentKey)) continue;
      const res =
        what === "dup"
          ? await run(r.key, (reason) => onAdd([{ values: r.values, partOf: null }], { afterKey: r.key, parentKey: r.parentKey }, reason))
          : await run(r.key, (reason) => onMove(r.key, what === "in" ? "indent" : what === "out" ? "outdent" : what, reason));
      if (!res.ok) break;
    }
    if (what === "dup") setPicked(new Set());
    backToGrid();
  };
  const bulkDelete = async () => {
    setAskDelete(false);
    // A line's parts go with it: they are not removed a second time.
    const list = pickedRows.filter((r) => !(r.parentKey && picked.has(r.parentKey)));
    // Kept to put back with Undo, as one row deleted is (review 24 Nov, S-29: deleting had no Undo).
    const back = list.map((r) => removedOf(r, rows.indexOf(r)));
    const gone: Removed[] = [];
    for (const [k, r] of [...list].reverse().entries()) {
      const res = await run(r.key, (reason) => onRemove(r.key, reason));
      if (!res.ok) break;
      gone.unshift(back[list.length - 1 - k]!);
    }
    setPicked(new Set());
    setSelecting(false);
    if (gone.length) {
      // A row that came after another one deleted goes back after the first line still there before them both;
      // put back from the last, each right after its line, they come back in their order.
      const heads = new Map(list.map((r, k) => [r.key, back[k]!]));
      const anchor = (at: Removed["at"]) => {
        let a = at;
        while (a.afterKey && heads.has(a.afterKey)) a = { ...a, afterKey: heads.get(a.afterKey)!.at.afterKey };
        return a;
      };
      const order = [...gone].reverse().map((g) => ({ lines: g.lines, at: anchor(g.at) }));
      setRemoved({
        label: gone.length === 1 ? gone[0]!.label : `${gone.length} ${noun}s`,
        lines: order[0]!.lines,
        at: order[0]!.at,
        more: order.slice(1),
      });
    }
  };
  const pickedLabel = `${pickedRows.length} selected`;
  const stopSelecting = () => {
    setPicked(new Set());
    setSelecting(false);
  };

  /* ---------- on a phone (design 16 Nov): a list, and one line at a time in a window of its own */

  const Noun = noun[0]!.toUpperCase() + noun.slice(1);
  const [editing, setEditing] = useState<{ key: string | null; at: { afterKey: string | null; parentKey: string | null }; n: number; added?: string; start?: LineValues } | null>(null);
  const [needsOnly, setNeedsOnly] = useState(false);
  /** The lines just added in the window: lit in the list until another window opens. */
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [moreOpen, setMoreOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const findRef = useRef<HTMLInputElement>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [totalsOpen, setTotalsOpen] = useState(false);
  /** The note of what the window just added was closed (or its moment passed). */
  const [noteGone, setNoteGone] = useState(false);
  /** The number a new line put here gets: "24", or "1.3" for a part (as in a sheet). */
  const numberFor = (at: { afterKey: string | null; parentKey: string | null }) => {
    if (at.parentKey) {
      const kids = rows.filter((x) => x.parentKey === at.parentKey);
      const after = at.afterKey === at.parentKey ? -1 : at.afterKey ? kids.findIndex((x) => x.key === at.afterKey) : kids.length - 1;
      return `${parentLabel(at.parentKey)}.${after + 2}`;
    }
    const tops = rows.filter((x) => !x.parentKey);
    if (at.afterKey) {
      const a = rows.find((x) => x.key === at.afterKey);
      const top = a?.parentKey ? rows.find((x) => x.key === a.parentKey) : a;
      if (top) return String(tops.indexOf(top) + 2);
    }
    return String(tops.length + 1);
  };
  /** Where a new part of a line goes: after its last part. */
  const partAt = (r: LineRow) => ({ afterKey: [...rows].reverse().find((x) => x.parentKey === r.key)?.key ?? r.key, parentKey: r.key });
  const firstLine = (r: LineRow) => (valueOf(r, columns[0]!.key) ?? "").split("\n")[0]!.trim();
  const valuesOf = (r: LineRow) => Object.fromEntries(columns.map((x) => [x.key, valueOf(r, x.key)]));
  const needing = rows.filter((r) => lineNeeds(r.values, columns, !!r.parentKey)).length;
  const phoneRows = needsOnly && needing ? visible.filter(({ r }) => lineNeeds(r.values, columns, !!r.parentKey)) : visible;
  // On a phone the price is typed right in the line (asked 19 Nov: no tap, sheet and window to price an item).
  const inRowPrice = !readOnly && !selecting ? phonePriceColumn(columns) : null;
  const editingRow = editing?.key ? (rows.find((r) => r.key === editing.key) ?? null) : null;
  const editingAt = editingRow ? phoneRows.findIndex(({ r }) => r.key === editingRow.key) : -1;
  /** A new part's line (what it goes under). */
  const editingParent = editing && !editing.key && editing.at.parentKey ? (rows.find((r) => r.key === editing.at.parentKey) ?? null) : null;
  const openLine = (key: string) => {
    setMenu(null);
    setNoteGone(false);
    setMessage(null);
    setFresh(new Set());
    setEditing((e) => ({ key, at: { afterKey: null, parentKey: null }, n: (e?.n ?? 0) + 1 }));
  };
  const openNew = (at: { afterKey: string | null; parentKey: string | null } = { afterKey: null, parentKey: null }, start?: LineValues) => {
    setMenu(null);
    setMoreOpen(false);
    setCtx(null);
    setMessage(null);
    setFresh(new Set());
    setNoteGone(false);
    findRef.current?.blur();
    setEditing((e) => ({ key: null, at, n: (e?.n ?? 0) + 1, start }));
  };
  /** A new part on a phone made an item of its own instead (what is typed stays): it goes at the end. */
  const makeItem = () => setEditing((e) => (e && !e.key ? { ...e, at: { afterKey: null, parentKey: null } } : e));
  /** The line window's save: a saved line's changed values, or a new line; then close, or the next one. */
  const saveLine = (values: LineValues, then: LineWindowThen) => {
    if (!editing) return;
    const n = editing.n + 1;
    if (editingRow) {
      const go = () => {
        if (then === "close") return setEditing(null);
        const to = phoneRows[editingAt + (then === "next" ? 1 : -1)];
        setEditing(to ? { key: to.r.key, at: { afterKey: null, parentKey: null }, n } : null);
      };
      const changed = Object.fromEntries(
        editable.filter((c) => (values[c.key] ?? "") !== (editingRow.values[c.key] ?? "")).map((c) => [c.key, values[c.key] ?? ""]),
      );
      if (!Object.keys(changed).length) return go();
      void run(editingRow.key, (reason) => onEdit(editingRow.key, changed, reason), go);
      return;
    }
    const at = editing.at;
    const no = numberFor(at);
    if (isBlank(values, columns, at.parentKey)) {
      if (then === "close") setEditing(null);
      return;
    }
    void run(
      "entry",
      (reason) => onAdd([{ values, partOf: null }], at, reason),
      (ok) => {
        if (ok.keys?.length) setFresh((f) => new Set([...f, ...ok.keys!]));
        if (then === "close") return setEditing(null);
        // The next one goes right after it (at the same level), or at the end.
        const last = ok.keys?.[ok.keys.length - 1];
        const next = last && (at.afterKey || at.parentKey) ? { afterKey: last, parentKey: at.parentKey } : at;
        setEditing({ key: null, at: next, n, added: `Added ${no} · ${(values[editable[0]!.key] ?? "").split("\n")[0]!.trim()}` });
      },
    );
  };

  // The window closed after adding: the last line added comes into view (lit; see `fresh`).
  const windowOpen = !!editing;
  useEffect(() => {
    if (windowOpen || !fresh.size) return;
    const last = [...fresh].at(-1)!;
    document.querySelector(`[data-line="${CSS.escape(last)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [windowOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  // On a phone, for a moment once the window closes: what was added, with Undo.
  const addedKeys = phone && !editing && !noteGone ? [...fresh].filter((k) => rows.some((r) => r.key === k)) : [];
  const addedOne = addedKeys.length === 1 ? rows.find((r) => r.key === addedKeys[0]) : null;
  const addedNote = addedKeys.length
    ? { keys: addedKeys, label: addedOne ? `Added ${numbers[rows.indexOf(addedOne)]} · ${firstLine(addedOne)}` : `Added ${addedKeys.length} ${noun}s` }
    : null;
  const addedId = addedKeys.join(",");
  useEffect(() => {
    if (!addedId) return;
    const t = setTimeout(() => setNoteGone(true), 8000);
    return () => clearTimeout(t);
  }, [addedId]);
  /** Undo what the window just added (a part goes with its item). */
  const undoAdded = async () => {
    if (!addedNote) return;
    const keys = addedNote.keys;
    setNoteGone(true);
    setFresh(new Set());
    for (const k of [...keys].reverse()) {
      const r = rows.find((x) => x.key === k);
      if (!r || (r.parentKey && keys.includes(r.parentKey))) continue;
      const res = await run(k, (reason) => onRemove(k, reason));
      if (!res.ok) break;
    }
  };

  /** Does a row action (from the ⋯ menu, the right-click menu or the toolbar). */
  const act = (key: RowActionKey, r: LineRow) => {
    // On a phone a new line is typed in its own window, where it goes.
    if (phone && key === "below") return openNew({ afterKey: r.key, parentKey: r.parentKey });
    if (phone && key === "part") return openNew(partAt(r));
    if (key === "edit") return openLine(r.key);
    if (key === "pick") {
      setMenu(null);
      setSelecting(true);
      return setPicked(new Set([r.key]));
    }
    if (key === "below") insertBelow(r);
    else if (key === "part") addPartTo(r);
    else if (key === "out") void move(r, "outdent");
    else if (key === "in") void move(r, "indent");
    else if (key === "up" || key === "down") void move(r, key);
    else if (key === "dup") void duplicate(r);
    else void remove(r, rows.indexOf(r));
  };

  /** Everything that can be done to a row: the same in the ⋯ menu, the right-click menu and the toolbar. */
  const actionsFor = (r: LineRow): RowAction[] => {
    const i = rows.indexOf(r);
    const part = !!r.parentKey;
    const parts = rows.filter((p) => p.parentKey === r.key).length;
    const siblings = rows.filter((x) => x.parentKey === r.parentKey);
    const at = siblings.indexOf(r);
    const list: RowAction[] = [
      { key: "below", icon: <Plus />, label: `Insert ${part ? "a part" : an(noun)} below`, short: "Insert below", hint: "Ctrl+Enter" },
    ];
    if (!flat && !part) list.push({ key: "part", icon: <ListPlus />, label: "Add a part to it", short: "Add a part" });
    if (!flat)
      list.push(
        part
          ? { key: "out", icon: <IndentDecrease />, label: `Make it ${an(noun)} of its own`, short: "Move out", hint: "Alt+Shift+←" }
          : {
              key: "in",
              icon: <IndentIncrease />,
              label: canIndent(rows, i) ? `Make it a part of ${numbers[rows.indexOf(lineAbove(rows, i)!)]}` : "Make it a part",
              short: "Make a part",
              hint: "Alt+Shift+→",
              disabled: !canIndent(rows, i),
            },
      );
    list.push(
      { key: "up", icon: <ArrowUp />, label: "Move up", short: "Up", hint: "Alt+↑", disabled: at === 0 },
      { key: "down", icon: <ArrowDown />, label: "Move down", short: "Down", hint: "Alt+↓", disabled: at === siblings.length - 1 },
      { key: "dup", icon: <Copy />, label: "Duplicate", short: "Duplicate", hint: "Ctrl+D" },
      {
        key: "del",
        icon: <Trash2 />,
        label: `Delete${parts ? ` with its ${parts} part${parts === 1 ? "" : "s"}` : ""}`,
        short: "Delete",
        hint: "Ctrl+Del",
        danger: true,
      },
    );
    return list;
  };

  /**
   * A phone item's sheet (design "Items on a small phone"): Edit first, Add a part (with the number it gets), Up and
   * Down side by side, make it a part or an item, Duplicate, Select more, then Delete last. A new item comes from +
   * at the top, so there is no "insert below".
   */
  const phoneActionsFor = (r: LineRow): RowAction[] => {
    const all = actionsFor(r);
    const pick = (k: RowActionKey) => all.filter((a) => a.key === k);
    const part = pick("part").map((a) => ({ ...a, label: "Add a part", note: numberFor(partAt(r)) }));
    return [
      { key: "edit", icon: <Pencil />, label: "Edit", short: "Edit" },
      ...part,
      ...pick("up").map((a) => ({ ...a, label: "Up" })),
      ...pick("down").map((a) => ({ ...a, label: "Down" })),
      ...pick("in"),
      ...pick("out"),
      ...pick("dup"),
      { key: "pick", icon: <SquareCheck />, label: "Select more", short: "Select" },
      ...pick("del"),
    ];
  };
  /** The top of a line's sheet: its number and name, then how many × its price = its amount, and its parts. */
  const sheetHead = (r: LineRow, i: number) => {
    const parts = rows.filter((p) => p.parentKey === r.key).length;
    const bits = linePhoneParts(r, columns, valuesOf(r));
    return (
      <div className="px-2.5 pt-1 pb-2">
        <p className="line-clamp-2 text-base leading-snug font-semibold">
          {numbers[i]} · {firstLine(r) || "No description yet"}
        </p>
        <p className="text-md text-text-2 tabular">
          {bits.line[0]}
          {bits.amount ? <> = {bits.amount}</> : null}
          {parts ? ` · ${parts} part${parts === 1 ? "" : "s"}` : r.parentKey ? ` · part of ${parentLabel(r.parentKey)}` : null}
        </p>
      </div>
    );
  };

  /* ---------- what is shown */

  // Fixed widths stay; flexible ones (the description) take the rest, with a floor so the grid scrolls sideways on a phone like a sheet.
  const widthOf = (w: string) => (/fr|minmax|auto/.test(w) ? undefined : w);
  const flexible = columns.filter((c) => !widthOf(c.width)).length;
  const fixedRem = columns.reduce((t, c) => t + (widthOf(c.width) ? parseFloat(c.width) : 0), 0);
  // The description takes what is left, at least 10rem, so a priced table with a Tax column fits a 900 px window.
  const actionsRem = readOnly ? 0 : flat || !partButton ? 5 : 7.75;
  const minWidth = `${3 + fixedRem + flexible * 10 + actionsRem}rem`;
  const cellBase = "h-9 border border-line px-2 align-middle text-sm";

  // The number the new row will get: "24", or "1.3" when it is a part (the number says it, as in a sheet).
  const nextNo = numberFor(entryAt);
  const canBePart = !flat && (entryAt.parentKey !== null || lineAbove(rows, entryIndex >= 0 ? blockEnd(rows, entryIndex) : rows.length) !== null);


  /* ---------- on a phone (design "Items on a small phone"): one line of tools, the items, the total in the footer */

  const footerSlot = useFooterSlot();
  const matching = q ? rows.filter(matches).length : rows.length;
  // What is missing, said once: "No price" when every item that needs something needs that, else "Needs something".
  const needWords = [...new Set(rows.map((r) => lineNeeds(r.values, columns, !!r.parentKey)).filter(Boolean))];
  const needLabel = needWords.length === 1 ? needWords[0]! : "Needs something";
  const menuRow = menu ? (rows.find((r) => r.key === menu) ?? null) : null;
  const rowDomId = (key: string) => `rowsheet-${menuId}-${key}`;

  // Find, + and ⋯ (design: one line that stays on top); while typing, Done in place of + and ⋯.

  // Select on a phone: the top says how many, Done ends it; the bar of what to do takes the footer's place.

  // The total: in the window's footer beside Save (a tap shows every total); without a footer place, under the items.
  const totalsInFooter = phone && !!footerSlot && !!(footer && total) && !selecting;

  // An empty list: the ways to start, Add first.


  const toolsShown = (rows.length > 8 || anyParts || tools || !readOnly || sheet) && !(selecting && !phone);
  return { rows, columns, noun, onAdd, onEdit, onRemove, onMove, readOnly, footer, empty, tools, error, flat, sheet, duplicates, fill, partButton, ways, caption, notice, suggest, total, numbers, dupOf, dupLabel, editable, entryAt, setEntryAt, entry, setEntry, adding, setAdding, busy, setBusy, message, setMessage, pending, setPending, removed, setRemoved, menu, setMenu, closeMenu, ctx, setCtx, closeCtx, ctxAnchor, menuId, folded, setFolded, query, setQuery, pasteOpen, setPasteOpen, pasteText, setPasteText, offer, setOffer, fromFile, setFromFile, focusNext, partNext, cells, picked, setPicked, selecting, setSelecting, phone, askDelete, setAskDelete, togglePick, focus, ref, run, parentLabel, entryCell, add, submitEntry, addLine, toPart, entryKey, entryPaste, addFromFile, addPasted, sel, setSel, cell, setCellState, open, setCell, shown, setShown, gridRef, cellId, ctxRow, q, matches, visible, anyParts, canUpload, excelAllowed, uploadLines, phonePicker, entryIndex, anchor, entryAfter, inline, rowLabel, order, valueOf, select, step, edit, saveValue, commit, cellKeyDown, gridKeyDown, removedOf, remove, undo, backToGrid, move, duplicate, insertBelow, addPartTo, pickedRows, bulk, bulkDelete, pickedLabel, stopSelecting, Noun, editing, setEditing, needsOnly, setNeedsOnly, fresh, setFresh, moreOpen, setMoreOpen, finding, setFinding, findRef, noticeOpen, setNoticeOpen, totalsOpen, setTotalsOpen, noteGone, setNoteGone, numberFor, partAt, firstLine, valuesOf, needing, phoneRows, inRowPrice, editingRow, editingAt, editingParent, openLine, openNew, makeItem, saveLine, windowOpen, addedKeys, addedOne, addedNote, addedId, undoAdded, act, actionsFor, phoneActionsFor, sheetHead, widthOf, flexible, fixedRem, actionsRem, minWidth, cellBase, nextNo, canBePart, footerSlot, matching, needWords, needLabel, menuRow, rowDomId, totalsInFooter, toolsShown };
}

export type LineTableState = ReturnType<typeof useLineTable>;
