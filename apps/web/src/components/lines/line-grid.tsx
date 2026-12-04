"use client";

import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  FileSpreadsheet,
  IndentDecrease,
  IndentIncrease,
  Loader2,
  MoreHorizontal,
  Plus,
  Search,
  SquareCheck,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { Button, cn, Input, Badge, Dash } from "@kebo/ui";
import { FloatingMenu } from "@/components/common/floating";
import { downloadSheet, ExcelMenu } from "@/components/sheets/excel-menu";
import { lineExport, lineTemplate } from "@/components/sheets/line-sheets";
import { isChoice, an, hasParts, isBlank, countWords, STICKY_HEAD } from "./line-model";
import { GridInput, RowMenu, MenuItem, BarButton } from "./line-pieces";
import type { LineTableState } from "./use-line-table";

/* The line table on a computer: its tools, the grid and the bar over ticked lines (state: use-line-table). */
/** Add first, then the other ways in, Find and the count (a computer). */
export function LineTools({ t }: { t: LineTableState }) {
  const { rows, columns, noun, readOnly, tools, flat, sheet, fill, numbers, menuId, folded, setFolded, query, setQuery, pasteOpen, setPasteOpen, setPicked, setSelecting, phone, addLine, anyParts, canUpload, uploadLines, phonePicker, moreOpen, setMoreOpen, openNew, toolsShown } = t;
  return (
      <div
        className={cn(
          "flex flex-col gap-2 empty:hidden",
          // A phone: Add and the count stay on top while the window scrolls, flush with its top edge (-top-5: over the
          // window's own 20px padding, so no row shows above them).
          fill && phone && "sticky -top-5 z-20 -mx-4 -mt-1 bg-surface px-4 pt-1 pb-2 shadow-[0_1px_0_var(--color-line)]",
        )}
      >
      {toolsShown && (
        <div className="flex flex-wrap items-center gap-2">
          {/* Add first (design rules 18 Nov): the main thing done here, then the other ways in. */}
          {!readOnly &&
            (phone ? (
              // A phone (design 18 Nov): one big Add, and ⋯ beside it for the other ways in (paste, Excel).
              <div className="flex w-full gap-2">
                <Button size="lg" variant="secondary" onClick={() => openNew()} className="flex-1">
                  <Plus aria-hidden /> Add {noun}
                </Button>
                <Button
                  id={`moreadd-${menuId}`}
                  size="lg"
                  variant="secondary"
                  onClick={() => setMoreOpen((o) => !o)}
                  aria-label="More ways to add"
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  disabled={phonePicker.busy}
                  className="aspect-square px-0"
                >
                  {phonePicker.busy ? <Loader2 className="animate-spin" aria-hidden /> : <MoreHorizontal aria-hidden />}
                </Button>
                {phonePicker.input}
              </div>
            ) : (
              <Button variant="secondary" onClick={addLine}>
                <Plus aria-hidden /> Add {noun}
              </Button>
            ))}
          {rows.length > 8 && (
            <div className="relative min-w-0 flex-1 basis-36">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <Input size="sm"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Find in ${rows.length} ${noun}s…`}
                aria-label={`Find ${an(noun)}`}
                className="pl-8"
                onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
              />
            </div>
          )}
          {!readOnly && !phone && (
            <Button size="sm" variant="secondary" onClick={() => setPasteOpen((o) => !o)} aria-expanded={pasteOpen}>
              <ClipboardPaste aria-hidden /> Paste items
            </Button>
          )}
          {anyParts && !phone && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setFolded((f) => (f.size ? new Set() : new Set(rows.filter((r) => hasParts(rows, r.key)).map((r) => r.key))))}
            >
              {folded.size ? <ChevronRight aria-hidden /> : <ChevronDown aria-hidden />} {folded.size ? "Show all parts" : "Hide parts"}
            </Button>
          )}
          {tools}
          {sheet && !phone && (
            <ExcelMenu
              className={cn(!(!readOnly && !phone && rows.length > 0) && "ml-auto")}
              noun={`${noun}s`}
              template={
                canUpload
                  ? () => lineTemplate({ name: `${sheet.name} - template`, columns, noun, flat, rows: sheet.templateRows })
                  : undefined
              }
              onUpload={
                canUpload
                  ? uploadLines
                  : undefined
              }
              exportSheet={rows.length ? () => lineExport({ name: sheet.name, columns, rows, numbers }) : undefined}
            />
          )}
          {/* Tick boxes only when asked for (design 18 Nov): the table stays clean; Done turns them off. */}
          {!readOnly && !phone && rows.length > 0 && <span className="ml-auto text-md text-text-2">{countWords(rows, noun)}</span>}
          {!readOnly && !phone && rows.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSelecting(true);
                setPicked(new Set());
              }}
            >
              <SquareCheck aria-hidden /> Select
            </Button>
          )}
        </div>
      )}
      </div>
  );
}

/** More ways to add, and Select: the record's own ways in, paste, Excel. */
export function MoreWays({ t }: { t: LineTableState }) {
  const { rows, columns, noun, flat, sheet, ways, numbers, setMessage, menuId, setPasteOpen, setPicked, setSelecting, canUpload, excelAllowed, phonePicker, setMoreOpen } = t;
  return (
        <FloatingMenu anchor={() => document.getElementById(`moreadd-${menuId}`)} onClose={() => setMoreOpen(false)} label="More ways to add, and Select" width={280}>
          {/* The record's own ways in first (Copy the customer's items…), then paste and Excel, then Select. */}
          {ways.map((w) => (
            <MenuItem
              key={w.key}
              icon={w.icon ?? <Copy />}
              note={w.note}
              onClick={() => {
                setMoreOpen(false);
                w.onSelect();
              }}
            >
              {w.label}
            </MenuItem>
          ))}
          <MenuItem
            icon={<ClipboardPaste />}
            note={ways.length ? undefined : "from Excel, WhatsApp, email"}
            onClick={() => {
              setMoreOpen(false);
              setPasteOpen(true);
            }}
          >
            Paste items
          </MenuItem>
          {canUpload && excelAllowed && (
            <MenuItem
              icon={<FileSpreadsheet />}
              onClick={() => {
                setMoreOpen(false);
                phonePicker.pick();
              }}
            >
              Import Excel
            </MenuItem>
          )}
          {/* The rest of the Excel button: its template, and the lines as a file. */}
          {sheet && excelAllowed && (canUpload || rows.length > 0) && <span role="separator" className="my-1 block h-px bg-line" />}
          {sheet && canUpload && excelAllowed && (
            <MenuItem
              icon={<Download />}
              onClick={() => {
                setMoreOpen(false);
                void downloadSheet(lineTemplate({ name: `${sheet.name} - template`, columns, noun, flat, rows: sheet.templateRows })).then(setMessage);
              }}
            >
              Download the template
            </MenuItem>
          )}
          {sheet && excelAllowed && rows.length > 0 && (
            <MenuItem
              icon={<Table2 />}
              onClick={() => {
                setMoreOpen(false);
                void downloadSheet(lineExport({ name: sheet.name, columns, rows, numbers })).then(setMessage);
              }}
            >
              Export to Excel
            </MenuItem>
          )}
          {rows.length > 0 && (
            <>
              <span role="separator" className="my-1 block h-px bg-line" />
              <MenuItem
                icon={<SquareCheck />}
                onClick={() => {
                  setMoreOpen(false);
                  setSelecting(true);
                  setPicked(new Set());
                }}
              >
                Select {noun}s
              </MenuItem>
            </>
          )}
        </FloatingMenu>
  );
}

/** The bar over the ticked lines (a computer): what to do with them all, and Done. */
export function SelectionBar({ t }: { t: LineTableState }) {
  const { noun, readOnly, flat, busy, selecting, phone, setAskDelete, pickedRows, bulk, pickedLabel, stopSelecting } = t;
  return (
!readOnly && !phone && (pickedRows.length > 0 || selecting) && (
    <div
      role="toolbar"
      aria-label={pickedRows.length ? pickedLabel : "Select items"}
      className="sticky top-0 z-10 flex min-h-11 flex-wrap items-center gap-0.5 rounded-[10px] border border-primary-line bg-primary-soft px-2 py-1 text-text"
    >
      <span className="mr-2 inline-flex h-6 items-center border-r border-primary-line pr-3.5 pl-1.5 text-sm font-bold text-primary">
        {pickedRows.length ? pickedLabel : `Tick the ${noun}s to work on`}
      </span>
      {pickedRows.length > 0 && (
        <>
      {!flat && pickedRows.some((r) => !r.parentKey) && (
        <BarButton onClick={() => void bulk("in")} disabled={busy !== null}>
          <IndentIncrease aria-hidden /> Make parts
        </BarButton>
      )}
      {!flat && pickedRows.some((r) => r.parentKey) && (
        <BarButton onClick={() => void bulk("out")} disabled={busy !== null}>
          <IndentDecrease aria-hidden /> Make {noun}s
        </BarButton>
      )}
      <BarButton onClick={() => void bulk("up")} disabled={busy !== null}>
        <ArrowUp aria-hidden /> Up
      </BarButton>
      <BarButton onClick={() => void bulk("down")} disabled={busy !== null}>
        <ArrowDown aria-hidden /> Down
      </BarButton>
      <BarButton onClick={() => void bulk("dup")} disabled={busy !== null}>
        <Copy aria-hidden /> Duplicate
      </BarButton>
      <BarButton onClick={() => setAskDelete(true)} disabled={busy !== null} danger>
        <Trash2 aria-hidden /> Delete
      </BarButton>
        </>
      )}
      <span className="flex-1" />
      <Button size="sm" variant="secondary" onClick={stopSelecting}>
        Done
      </Button>
    </div>
  )
  ) || null;
}

/** The new line: the same plain cells as the lines above, column words in grey. */
export function EntryRow({ t }: { t: LineTableState }) {
  const { columns, noun, readOnly, flat, partButton, entryAt, setEntryAt, entry, setEntry, busy, ref, parentLabel, entryCell, submitEntry, toPart, entryKey, entryPaste, sel, setSel, inline, order, select, cellBase, nextNo, canBePart } = t;
  return (
readOnly ? null : (
    // The new line (design 18 Nov): the same plain cells as the lines above, column words in grey; the cell being
    // typed in has the same outline as a saved cell being changed.
    <tr key="entry" aria-label={`New ${entryAt.parentKey ? `part of ${parentLabel(entryAt.parentKey)}` : noun}`} className={cn(inline ? "bg-primary-soft/30" : "bg-surface-2/30")}>
      <td className={cn(cellBase, "bg-primary-soft/40 px-1 text-center text-xs font-semibold text-primary tabular")}>
        {canBePart ? (
          <button
            type="button"
            onClick={() => toPart(!entryAt.parentKey)}
            className="rounded px-1 font-semibold text-primary hover:bg-primary-soft"
            title={entryAt.parentKey ? `Part ${nextNo}: click (or Shift+Tab) to make it ${an(noun)} of its own` : `New ${noun} ${nextNo}: click (or Tab) to make it a part of the ${noun} above`}
            aria-label={entryAt.parentKey ? `New part ${nextNo}; make it ${an(noun)} of its own` : `New ${noun} ${nextNo}; make it a part`}
          >
            {nextNo}
          </button>
        ) : (
          <span>{nextNo}</span>
        )}
      </td>
      {columns.map((c) => (
        <td
          key={c.key}
          className={cn(
            cellBase,
            "p-0 align-top",
            !c.input && "bg-surface-2/40",
            sel?.row === "entry" && sel.col === c.key && "outline-2 -outline-offset-2 outline-primary has-[:focus]:outline-transparent",
          )}
          onMouseDown={() => setSel({ row: "entry", col: c.key })}
        >
          {c.input ? (
            <GridInput
              col={c}
              value={entry[c.key] ?? ""}
              onChange={(v) => setEntry((s) => ({ ...s, [c.key]: v }))}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp" && c.input !== "textarea" && !isChoice(c)) {
                  const above = order[order.indexOf("entry") - 1];
                  if (above) {
                    e.preventDefault();
                    select(above, c.key);
                    return;
                  }
                }
                entryKey(e, c);
              }}
              onFocus={() => setSel({ row: "entry", col: c.key })}
              onPaste={c.input === "textarea" ? entryPaste : undefined}
              inputRef={ref(entryCell(c.key))}
              label={`New ${noun}: ${c.label}`}
              placeholder={c.input === "textarea" ? (entryAt.parentKey ? `Part of ${parentLabel(entryAt.parentKey)}` : c.label) : c.placeholder}
            />
          ) : (
            <span className={cn("block px-2 leading-9 text-muted", c.align === "right" && "text-right")}>—</span>
          )}
        </td>
      ))}
      <td className={cn(cellBase, "px-1 text-center")}>
        {busy === "entry" ? (
          <Loader2 className="mx-auto size-4 animate-spin text-muted" aria-label="Saving" />
        ) : (
          <span className="flex items-center justify-end gap-0.5 pr-1">
            <Button
              size="sm"
              variant="brand"
              onClick={() => void submitEntry()}
              aria-label={`Add the ${noun}`}
              aria-keyshortcuts="Enter"
              disabled={isBlank(entry, columns, entryAt.parentKey)}
              // Grey until something is typed (design 18 Nov), then the brand colour.
              className="gap-1.5 pr-2 pl-2.5 disabled:bg-surface-3 disabled:text-muted disabled:opacity-100 disabled:shadow-none"
            >
              <Check aria-hidden /> Add
              {/* The key, drawn (not text): the button's name stays "Add the item". */}
              {!inline && !flat && partButton && <kbd aria-hidden className="rounded bg-white/20 px-1.5 font-sans text-2xs leading-5 font-semibold before:content-['Enter']" />}
            </Button>
            {inline && (
              <Button size="icon-xs" variant="ghost" onClick={() => setEntryAt({ afterKey: null, parentKey: null })} aria-label="Stop adding here" title="Esc">
                <X aria-hidden />
              </Button>
            )}
          </span>
        )}
      </td>
    </tr>
  )
  ) || null;
}

/** The lines as a grid (a computer): the keyboard moves between cells, the new line at its place. */
export function LineGrid({ t }: { t: LineTableState }) {
  const { rows, columns, noun, readOnly, footer, empty, flat, fill, partButton, numbers, dupOf, editable, setEntry, adding, busy, menu, setMenu, closeMenu, setCtx, menuId, folded, setFolded, query, offer, setOffer, picked, setPicked, selecting, togglePick, ref, addPasted, sel, setSel, cell, setCell, gridRef, cellId, q, visible, anyParts, entryAfter, rowLabel, valueOf, select, edit, commit, cellKeyDown, gridKeyDown, pickedRows, act, actionsFor, widthOf, actionsRem, minWidth, cellBase } = t;
  return (
      <div className={cn("overflow-hidden bg-surface", !readOnly && "rounded-lg border border-line", fill && "md:flex md:min-h-0 md:flex-1 md:flex-col")}>
        {/* The table takes the keyboard: Tab comes to it, the arrow keys move between cells (or scroll read-only lines
            sideways), Enter or typing changes the chosen cell, Esc lets go of it. */}
        <div
          ref={gridRef}
          // Reached with Tab whether or not it can be changed (review 24 Nov: an editable grid could not be reached
          // from the keyboard at all); coming in, the first cell is chosen, and the arrow keys move from there.
          tabIndex={0}
          onFocus={(e) => {
            if (readOnly || sel || cell || e.target !== gridRef.current) return;
            const first = rows[0];
            const col = columns.find((c) => c.input) ?? columns[0];
            if (first && col) setSel({ row: first.key, col: col.key });
          }}
          onKeyDown={gridKeyDown}
          // Fill (design rules: the tools and the head stay, only the items scroll): the rows take what the window has left
          // and scroll inside; the table as a whole keeps its least height (min-h-80 below).
          className={cn("relative scroll-x scroll-lg focus-visible:-outline-offset-2", fill && "md:min-h-0 md:flex-1 md:scroll-xy")}
          aria-label={`${noun[0]!.toUpperCase()}${noun.slice(1)}s`}
          role="region"
        >
          <table role="grid" aria-rowcount={rows.length + 1} className="w-full border-collapse [&_tr>*:first-child]:border-l-0 [&_tr>*:last-child]:border-r-0" style={{ minWidth }}>
            <colgroup>
              <col style={{ width: readOnly ? "3rem" : selecting ? (anyParts ? "5.5rem" : "4.5rem") : anyParts ? "4rem" : "3rem" }} />
              {columns.map((c) => (
                <col key={c.key} style={{ width: widthOf(c.width) }} />
              ))}
              {!readOnly && <col style={{ width: `${actionsRem}rem` }} />}
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={cn("h-8 border border-t-0 border-line bg-surface-2 px-1 text-center text-xs font-medium text-muted", fill && STICKY_HEAD)}>
                  {readOnly || !selecting ? (
                    "No."
                  ) : (
                    <span className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label={`Select all ${noun}s`}
                        checked={rows.length > 0 && pickedRows.length === rows.length}
                        ref={(el) => {
                          if (el) el.indeterminate = pickedRows.length > 0 && pickedRows.length < rows.length;
                        }}
                        disabled={!rows.length}
                        onChange={() => setPicked(pickedRows.length === rows.length ? new Set() : new Set(rows.map((r) => r.key)))}
                        className="size-4 cursor-pointer accent-primary-solid"
                      />
                      No.
                    </span>
                  )}
                </th>
                {columns.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    className={cn("h-8 border border-t-0 border-line bg-surface-2 px-2 py-1 text-left text-xs leading-tight font-medium text-text-2", c.align === "right" && "text-right", fill && STICKY_HEAD)}
                  >
                    {c.label}
                  </th>
                ))}
                {!readOnly && (
                  <th scope="col" className={cn("h-8 border border-t-0 border-line bg-surface-2", fill && STICKY_HEAD)}>
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && readOnly && (
                <tr>
                  <td colSpan={columns.length + 1} className="px-3 py-6 text-center text-sm text-muted">
                    {empty ?? `No ${noun}s yet.`}
                  </td>
                </tr>
              )}
              {rows.length === 0 && !readOnly && empty && (
                <tr>
                  <td colSpan={columns.length + 2} className="px-3 py-2 text-sm text-muted">
                    {empty}
                  </td>
                </tr>
              )}
              {q && !visible.length && (
                <tr>
                  <td colSpan={columns.length + 2} className="px-3 py-4 text-sm text-muted">
                    Nothing matches &ldquo;{query}&rdquo;.
                  </td>
                </tr>
              )}
              {visible.map(({ r, i }) => {
                const no = numbers[i]!;
                const label = rowLabel(i);
                const parts = rows.filter((p) => p.parentKey === r.key).length;
                const rowSelected = sel?.row === r.key;
                return [
                  <tr
                    key={r.key}
                    aria-label={label}
                    aria-rowindex={i + 1}
                    className={cn("group", rowSelected && "bg-primary-soft/20", dupOf.has(r.key) && "bg-warn-soft/40", picked.has(r.key) && "bg-primary-soft/45")}
                    onContextMenu={(e) => {
                      if (readOnly || cell) return;
                      e.preventDefault();
                      setSel((s) => (s?.row === r.key ? s : { row: r.key, col: (editable[0] ?? columns[0]!).key }));
                      setCtx({ row: r.key, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <th
                      scope="row"
                      className={cn(
                        cellBase,
                        "relative bg-surface-2 px-1 text-center text-xs font-normal whitespace-nowrap text-muted tabular",
                        !readOnly && "cursor-pointer hover:bg-surface-3",
                        rowSelected && "bg-primary-soft text-primary hover:bg-primary-soft",
                      )}
                      title={readOnly ? undefined : "Select the row; right-click for its actions"}
                      onMouseDown={(e) => {
                        if (readOnly || (e.target as HTMLElement).closest("button,input")) return;
                        e.preventDefault();
                        if (cell) commit();
                        select(r.key, (editable[0] ?? columns[0]!).key);
                        gridRef.current?.focus({ preventScroll: true }); // now, so a shortcut pressed right after works
                      }}
                    >
                      <span className="inline-flex items-center gap-0.5">
                        {parts > 0 && !q ? (
                          // At the edge (24 px, apart from the tick box), so a click on the number itself selects the row.
                          <button
                            type="button"
                            className="absolute top-1/2 left-0 grid size-6 -translate-y-1/2 place-items-center rounded text-muted hover:bg-surface-3"
                            aria-label={folded.has(r.key) ? `Show the ${parts} parts of ${no}` : `Hide the parts of ${no}`}
                            aria-expanded={!folded.has(r.key)}
                            onClick={() =>
                              setFolded((f) => {
                                const n = new Set(f);
                                if (n.has(r.key)) n.delete(r.key);
                                else n.add(r.key);
                                return n;
                              })
                            }
                          >
                            {folded.has(r.key) ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
                          </button>
                        ) : null}
                        {!readOnly && selecting ? (
                          <input
                            type="checkbox"
                            aria-label={`Select ${label}`}
                            checked={picked.has(r.key)}
                            onChange={() => togglePick(r.key)}
                            className={cn("mr-1.5 size-4 cursor-pointer accent-primary-solid", anyParts && "ml-4")}
                          />
                        ) : (
                          anyParts && !readOnly && <span aria-hidden className="w-4" />
                        )}
                        {no}
                      </span>
                    </th>
                    {columns.map((c, n) => {
                      const isSel = sel?.row === r.key && sel.col === c.key;
                      const isEditing = cell?.row === r.key && cell.col === c.key;
                      const value = valueOf(r, c.key);
                      return (
                        <td
                          key={c.key}
                          role="gridcell"
                          aria-selected={isSel}
                          aria-readonly={!c.input || readOnly}
                          title={!readOnly && c.input && isSel && !isEditing ? "Type, or press Enter, to change it" : undefined}
                          data-cell={cellId(r.key, c.key)}
                          className={cn(
                            cellBase,
                            isEditing ? "p-0" : "py-1",
                            c.align === "right" && "text-right tabular",
                            isSel && !isEditing && "outline-2 -outline-offset-2 outline-primary",
                            !readOnly && c.input && "cursor-cell",
                            !c.input && !isEditing && "bg-surface-2/40 text-text-2",
                          )}
                          onMouseDown={(e) => {
                            if (isEditing || (e.target as HTMLElement).closest("button,a,input,textarea,select")) return;
                            e.preventDefault();
                            if (cell) commit();
                            // A dropdown opens with one click, as in a sheet; other cells take a second click (or typing).
                            if (isSel || (isChoice(c) && !readOnly)) edit(r.key, c.key);
                            else select(r.key, c.key);
                          }}
                          onDoubleClick={() => edit(r.key, c.key)}
                        >
                          {isEditing ? (
                            <GridInput
                              col={c}
                              value={cell.value}
                              onChange={(v) => setCell((x) => x && { ...x, value: v })}
                              onPick={(v) => {
                                // A choice from a dropdown is saved at once, as in a sheet.
                                setCell((x) => x && { ...x, value: v });
                                commit();
                              }}
                              autoOpen
                              onKeyDown={(e) => cellKeyDown(e, c)}
                              onBlur={() => commit()}
                              inputRef={ref(cellId(r.key, c.key))}
                              label={`${label}: ${c.label}`}
                            />
                          ) : n === 0 ? (
                            <span className="block min-w-0">
                              <span className="line-clamp-3 whitespace-pre-line">{c.format ? c.format({ ...r.values, [c.key]: value }, r) : value}</span>
                              {r.badge}
                              {dupOf.has(r.key) && (
                                <Badge size="sm" tone="warn" className="ml-1.5">Same as {dupOf.get(r.key)}?</Badge>
                              )}
                            </span>
                          ) : isChoice(c) && !readOnly ? (
                            <span className="flex items-center justify-between gap-1">
                              <span className="min-w-0 truncate">
                                {c.format ? c.format(Object.fromEntries(columns.map((x) => [x.key, valueOf(r, x.key)])), r) : value || <Dash />}
                              </span>
                              <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden />
                            </span>
                          ) : c.format ? (
                            c.format(Object.fromEntries(columns.map((x) => [x.key, valueOf(r, x.key)])), r)
                          ) : (
                            value || <Dash />
                          )}
                        </td>
                      );
                    })}
                    {!readOnly && (
                      <td className={cn(cellBase, "relative px-1 text-center")}>
                        {busy === r.key ? (
                          <Loader2 className="mx-auto size-4 animate-spin text-muted" aria-label="Saving" />
                        ) : (
                          <span className="flex items-center justify-end gap-0.5">
                          {!flat && !r.parentKey && partButton && (
                            <Button size="xs" variant="ghost" onClick={() => act("part", r)} aria-label={`Add a part to ${label}`} className="px-1.5 text-primary hover:text-primary">
                              <Plus aria-hidden /> Part
                            </Button>
                          )}
                          <Button
                            id={`rowmenu-${menuId}-${r.key}`}
                            size="icon-xs"
                            variant="ghost"
                            onClick={() => setMenu(menu === r.key ? null : r.key)}
                            aria-label={`More for ${label}`}
                            aria-haspopup="menu"
                            aria-expanded={menu === r.key}
                            className={cn(!rowSelected && menu !== r.key && "sm:opacity-40 sm:group-hover:opacity-100")}
                          >
                            <MoreHorizontal aria-hidden />
                          </Button>
                          </span>
                        )}
                        {menu === r.key && (
                          <RowMenu onClose={closeMenu} anchorId={`rowmenu-${menuId}-${r.key}`} label={label}>
                            {actionsFor(r).map((a) => (
                              <MenuItem key={a.key} icon={a.icon} onClick={() => act(a.key, r)} disabled={a.disabled} danger={a.danger} hint={a.hint}>
                                {a.label}
                              </MenuItem>
                            ))}
                          </RowMenu>
                        )}
                      </td>
                    )}
                  </tr>,
                  entryAfter === i ? <EntryRow key="entry" t={t} /> : null,
                ];
              })}
              {entryAfter === null && <EntryRow t={t} />}
            </tbody>
          </table>
        </div>
        {(offer || adding.length > 0) && (
          <div className="flex flex-col gap-1.5 border-t border-line px-3 py-2">
            {offer && (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-info-soft px-3 py-2 text-sm">
                <span>
                  You pasted {offer.items.length} lines of text. Make them {offer.items.length} {noun}s?
                </span>
                <Button size="xs" variant="primary" onClick={() => void addPasted(offer.items).then(() => setEntry((v) => ({ ...v, description: offer.before })))}>
                  Add {offer.items.length} {noun}s
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setOffer(null)}>
                  Keep as one description
                </Button>
              </div>
            )}
            {adding.map((v, n) => (
              <div key={n} className="flex items-center gap-2 text-sm text-muted">
                <Loader2 className="size-3.5 animate-spin" aria-hidden /> {(v.description ?? "").split("\n")[0]}
              </div>
            ))}
          </div>
        )}
        {footer && <div className="border-t border-line bg-surface lg:sticky lg:bottom-0">{footer}</div>}
      </div>
  );
}
