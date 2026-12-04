"use client";

import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  ChevronUp,
  ClipboardPaste,
  Copy,
  FileSpreadsheet,
  IndentDecrease,
  IndentIncrease,
  Info,
  Loader2,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { Button, cn, Input } from "@kebo/ui";
import { FloatingMenu } from "@/components/common/floating";
import { lineNeeds, linePhoneParts, PhoneLineRow, PhonePriceBox } from "./phone-lines";
import { BottomSheet } from "@/components/common/bottom-sheet";
import { an, countWords, type RowAction } from "./line-model";
import { SelectBarButton, MenuItem } from "./line-pieces";
import type { LineTableState } from "./use-line-table";

/* The line table on a phone: its tools, the rows and the select bar (state: use-line-table). */
/** On a phone: Find, + and ⋯ on one line that stays on top; while typing, Done. */
export function PhoneTools({ t }: { t: LineTableState }) {
  const { rows, noun, readOnly, menuId, query, setQuery, q, phonePicker, moreOpen, setMoreOpen, finding, setFinding, findRef, openNew, matching } = t;
  return (
!readOnly && (
    <div className="flex items-center gap-2">
      {rows.length > 0 && (
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input
            ref={findRef}
            data-items-find=""
            type="search"
            enterKeyHint="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setFinding(true)}
            onBlur={() => setFinding(false)}
            placeholder={`Find in ${rows.length} ${noun}${rows.length === 1 ? "" : "s"}`}
            aria-label={`Find ${an(noun)}`}
            className={cn("h-10 pl-9 text-base [&::-webkit-search-cancel-button]:hidden", q && "pr-16")}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                findRef.current?.blur();
              }
            }}
          />
          {q && (
            <span aria-live="polite" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-text-2 tabular">
              {matching} of {rows.length}
            </span>
          )}
        </div>
      )}
      {finding ? (
        <Button
          type="button"
          variant="ghost"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => findRef.current?.blur()}
          className="shrink-0 px-2 font-bold text-primary hover:text-primary"
        >
          Done
        </Button>
      ) : (
        rows.length > 0 && (
          <>
            <Button type="button" variant="secondary" onClick={() => openNew()} aria-label={`Add ${noun}`} className="w-11 shrink-0 px-0 [&_svg]:size-[22px]">
              <Plus aria-hidden strokeWidth={2.6} />
            </Button>
            <Button
              id={`moreadd-${menuId}`}
              type="button"
              size="icon"
              variant="secondary"
              onClick={() => setMoreOpen((o) => !o)}
              aria-label="More ways to add, and Select"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              disabled={phonePicker.busy}
              className="shrink-0"
            >
              {phonePicker.busy ? <Loader2 className="animate-spin" aria-hidden /> : <MoreHorizontal aria-hidden />}
            </Button>
          </>
        )
      )}
      {phonePicker.input}
    </div>
  )
  ) || null;
}

/** On a phone, selecting: how many, and Done. */
export function PhoneSelectTop({ t }: { t: LineTableState }) {
  const { noun, pickedRows, pickedLabel, stopSelecting } = t;
  return (
(
    <div className="flex min-h-11 items-center justify-between gap-2 rounded-[10px] bg-primary-soft px-3 text-primary">
      <span className="text-lead font-bold">{pickedRows.length ? pickedLabel : `Tap the ${noun}s to select them`}</span>
      <Button type="button" variant="ghost" onClick={stopSelecting} className="px-2 font-bold text-primary hover:text-primary">
        Done
      </Button>
    </div>
  )
  );
}

/** On a phone, selecting: the bar of what to do, in the footer's place. */
export function PhoneSelectBar({ t }: { t: LineTableState }) {
  const { noun, flat, busy, selecting, setAskDelete, pickedRows, bulk, pickedLabel } = t;
  return (
selecting && pickedRows.length > 0 && (
    <div role="toolbar" aria-label={pickedLabel} className="fixed inset-x-0 bottom-0 z-[90] grid auto-cols-fr grid-flow-col border-t border-line bg-surface px-1 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-pop">
      {!flat && pickedRows.some((r) => !r.parentKey) && (
        <SelectBarButton onClick={() => void bulk("in")} disabled={busy !== null} icon={<IndentIncrease aria-hidden />}>
          Make parts
        </SelectBarButton>
      )}
      {!flat && pickedRows.some((r) => r.parentKey) && (
        <SelectBarButton onClick={() => void bulk("out")} disabled={busy !== null} icon={<IndentDecrease aria-hidden />}>
          Make {noun}s
        </SelectBarButton>
      )}
      <SelectBarButton onClick={() => void bulk("up")} disabled={busy !== null} icon={<ArrowUp aria-hidden />}>
        Up
      </SelectBarButton>
      <SelectBarButton onClick={() => void bulk("down")} disabled={busy !== null} icon={<ArrowDown aria-hidden />}>
        Down
      </SelectBarButton>
      <SelectBarButton onClick={() => void bulk("dup")} disabled={busy !== null} icon={<Copy aria-hidden />}>
        Duplicate
      </SelectBarButton>
      <SelectBarButton onClick={() => setAskDelete(true)} disabled={busy !== null} icon={<Trash2 aria-hidden />} danger>
        Delete
      </SelectBarButton>
    </div>
  )
  ) || null;
}

/** The total in the window's footer beside Save (a tap shows every total). */
export function TotalButton({ t }: { t: LineTableState }) {
  const { footer, total, setTotalsOpen } = t;
  return (
footer && total && (
    <button type="button" onClick={() => setTotalsOpen(true)} aria-haspopup="dialog" className="flex min-w-0 flex-col items-start text-left">
      <span className="flex items-center gap-1 text-xs text-text-2">
        {total.label} <ChevronUp className="size-3.5" aria-hidden />
      </span>
      <span className="max-w-full truncate text-lead font-bold tabular">{total.value}</span>
    </button>
  )
  ) || null;
}

/** An empty list on a phone: the ways to start, Add first. */
export function PhoneEmpty({ t }: { t: LineTableState }) {
  const { noun, readOnly, empty, ways, setPasteOpen, canUpload, excelAllowed, phonePicker, openNew } = t;
  return (
(
    <div className="flex flex-col gap-2.5 py-3">
      <p className="text-base font-semibold">No {noun}s yet</p>
      {empty ? <div className="text-sm text-text-2">{empty}</div> : <p className="text-sm text-text-2">Add them one by one, or bring them in at once.</p>}
      {!readOnly && (
        <>
          <Button size="lg" type="button" variant="primary" onClick={() => openNew()}>
            <Plus aria-hidden /> Add {noun}
          </Button>
          {ways.map((w) => (
            <Button key={w.key} type="button" variant="secondary" onClick={w.onSelect}>
              {w.icon ?? <Copy aria-hidden />} {w.label}
              {w.note ? ` · ${w.note}` : ""}
            </Button>
          ))}
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="secondary" onClick={() => setPasteOpen(true)}>
              <ClipboardPaste aria-hidden /> Paste items
            </Button>
            {canUpload && excelAllowed && (
              <Button type="button" variant="secondary" onClick={() => phonePicker.pick()}>
                <FileSpreadsheet aria-hidden /> Import Excel
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
  );
}

/** On a phone: the lines as rows, one at a time in a window of its own. */
export function PhoneList({ t }: { t: LineTableState }) {
  const { rows, columns, noun, readOnly, footer, caption, notice, suggest, numbers, dupOf, adding, busy, menu, setMenu, closeMenu, menuId, query, picked, setPicked, selecting, setSelecting, togglePick, q, rowLabel, valueOf, saveValue, Noun, needsOnly, setNeedsOnly, fresh, noticeOpen, setNoticeOpen, totalsOpen, setTotalsOpen, valuesOf, needing, phoneRows, inRowPrice, openNew, act, phoneActionsFor, sheetHead, footerSlot, matching, needLabel, menuRow, rowDomId, totalsInFooter } = t;
  return (
(
    <div className="flex flex-col gap-2">
      {notice && rows.length > 0 && (
        <div className="flex items-start gap-2 rounded-[10px] border border-info/20 bg-info-soft px-3 py-2 text-md text-text">
          <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
          <span className={cn("min-w-0 flex-1", !noticeOpen && "truncate")}>{notice}</span>
          <button type="button" onClick={() => setNoticeOpen((o) => !o)} aria-expanded={noticeOpen} className="shrink-0 font-bold text-info underline underline-offset-2">
            {noticeOpen ? "Less" : "More"}
          </button>
        </div>
      )}
      {needing > 0 && !readOnly && !selecting && (
        <div role="group" aria-label={`Show ${noun}s`} className="flex flex-wrap gap-1.5">
          {[
            { on: !needsOnly, label: "All", n: rows.length, set: false },
            { on: needsOnly, label: needLabel, n: needing, set: true },
          ].map((f) => (
            <button
              key={f.label}
              type="button"
              aria-pressed={f.on}
              onClick={() => setNeedsOnly(f.set)}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-md aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:font-semibold aria-pressed:text-primary"
            >
              {f.label} <b className="tabular">{f.n}</b>
            </button>
          ))}
        </div>
      )}
      {rows.length > 0 && (
        <p className="truncate text-xs text-text-2">
          {q ? `${matching} of ${rows.length} match “${query.trim()}”` : selecting ? `Tap the ${noun}s to select them` : [countWords(rows, noun), caption].filter(Boolean).map((x, n) => (
            <span key={n}>
              {n > 0 && " · "}
              {x}
            </span>
          ))}
        </p>
      )}
      {rows.length === 0 ? (
        <PhoneEmpty t={t} />
      ) : phoneRows.length === 0 ? (
        <div className="flex flex-col gap-2 py-3">
          {q ? (
            <>
              <p className="text-base font-semibold">Nothing matches “{query.trim()}”</p>
              <p className="text-sm text-text-2">Look for a word of its name or its model.</p>
              {!readOnly && (
                <Button
                  type="button"
                  variant="secondary"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => openNew({ afterKey: null, parentKey: null }, { [columns[0]!.key]: query.trim() })}
                 
                >
                  <Plus aria-hidden /> Add “{query.trim()}” as {an(noun)}
                </Button>
              )}
            </>
          ) : (
            <p className="text-sm text-text-2">Every {noun} has what it needs.</p>
          )}
        </div>
      ) : (
        <div className={cn("overflow-hidden bg-surface", !readOnly && "rounded-lg border border-line")}>
          <ul aria-label={`${Noun}s`}>
            {phoneRows.map(({ r, i }, at) => {
              const bits = linePhoneParts(r, columns, valuesOf(r), !!inRowPrice);
              return (
                <PhoneLineRow
                  field={
                    inRowPrice && (
                      <PhonePriceBox
                        value={valueOf(r, inRowPrice.key)}
                        onCommit={(v) => saveValue(r.key, inRowPrice.key, v)}
                        label={`${inRowPrice.label} for ${numbers[i]}`}
                        index={at}
                        group={menuId}
                        needed={!r.parentKey}
                      />
                    )
                  }
                  key={r.key}
                  no={numbers[i]!}
                  kind={r.parentKey ? "Part" : Noun}
                  name={(valueOf(r, columns[0]!.key) ?? "").split("\n")[0]!.trim()}
                  under={bits.under}
                  line={bits.line}
                  amount={bits.amount}
                  needs={lineNeeds(valuesOf(r), columns, !!r.parentKey)}
                  fresh={fresh.has(r.key)}
                  lineKey={r.key}
                  rowId={rowDomId(r.key)}
                  badge={r.badge}
                  part={!!r.parentKey}
                  busy={busy === r.key}
                  dup={dupOf.has(r.key) ? `Same as ${dupOf.get(r.key)}?` : null}
                  pick={selecting ? { on: picked.has(r.key), toggle: () => togglePick(r.key) } : undefined}
                  open={menu === r.key}
                  onOpen={readOnly ? undefined : () => setMenu(menu === r.key ? null : r.key)}
                  onHold={
                    readOnly
                      ? undefined
                      : () => {
                          setMenu(null);
                          setSelecting(true);
                          setPicked(new Set([r.key]));
                        }
                  }
                />
              );
            })}
          </ul>
          {adding.length > 0 &&
            adding.map((v, n) => (
              <div key={n} className="flex items-center gap-2 border-t border-line px-3 py-2 text-sm text-muted">
                <Loader2 className="size-3.5 animate-spin" aria-hidden /> {(v[columns[0]!.key] ?? "").split("\n")[0]}
              </div>
            ))}
        </div>
      )}
      {suggest && !q && !selecting && rows.length > 0 && (
        <div className="flex items-center gap-2 rounded-xl border-[1.5px] border-dashed border-line-strong px-3 py-2.5 text-md text-text-2">
          <span className="min-w-0 flex-1">{suggest.text}</span>
          <button type="button" onClick={suggest.onSelect} className="shrink-0 font-bold text-primary">
            {suggest.label}
          </button>
        </div>
      )}
      {/* The totals: in the window's footer (nothing floats over the items); without a footer place, under them. */}
      {footer && rows.length > 0 && !totalsInFooter && <div className="rounded-lg border border-line bg-surface-2">{footer}</div>}
      {totalsInFooter && createPortal(<TotalButton t={t} />, footerSlot!)}
      {totalsOpen && footer && (
        <BottomSheet title="Totals" sub={`${countWords(rows, noun)} · from the ${noun}s as they are now`} onClose={() => setTotalsOpen(false)}>
          {footer}
        </BottomSheet>
      )}
      {menuRow && !selecting && (
        <FloatingMenu anchor={() => document.getElementById(rowDomId(menuRow.key))} onClose={closeMenu} label={rowLabel(rows.indexOf(menuRow))} header={sheetHead(menuRow, rows.indexOf(menuRow))} width={260}>
          {(() => {
            const list = phoneActionsFor(menuRow);
            const item = (a: RowAction) => (
              <MenuItem key={a.key} icon={a.icon} onClick={() => act(a.key, menuRow)} disabled={a.disabled} danger={a.danger} note={a.note} strong={a.key === "edit"}>
                {a.label}
              </MenuItem>
            );
            const up = list.find((a) => a.key === "up");
            const down = list.find((a) => a.key === "down");
            return list.map((a) =>
              a.key === "up" && down ? (
                // Up and Down side by side (design): one row.
                <div key="updown" className="grid grid-cols-2 gap-1">
                  {item(a)}
                  {item(down)}
                </div>
              ) : a.key === "down" && up ? null : (
                item(a)
              ),
            );
          })()}
        </FloatingMenu>
      )}
      <PhoneSelectBar t={t} />
    </div>
  )
  );
}
