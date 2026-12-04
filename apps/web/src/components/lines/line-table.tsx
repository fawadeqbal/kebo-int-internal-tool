"use client";

import {
  X,
} from "lucide-react";
import { ConfirmDialog } from "@/components/common/dialog";
import { Button, cn } from "@kebo/ui";
import { FloatingMenu } from "@/components/common/floating";
import { LineWindow } from "./phone-lines";
import { type LineTableProps, initialValues, countWords } from "./line-model";
import { MenuItem, ReasonBox, PastePanel, FilePanel } from "./line-pieces";
import { useLineTable } from "./use-line-table";
import { LineGrid, LineTools, MoreWays, SelectionBar } from "./line-grid";
import { PhoneList, PhoneSelectTop, PhoneTools } from "./line-phone";

export * from "./line-model";

/**
 * Lines as a quick table for long lists (100+ lines). Saved lines are compact
 * read-only rows; click one (or ✎) to change it in place — Enter saves, Esc
 * cancels. The row at the bottom adds lines: type and press Enter; Tab on an
 * empty new row makes it a part of the line above. A list pasted from Excel,
 * WhatsApp or an email becomes rows. Each change is saved as it is made;
 * a removed line can be put back with Undo.
 */
export function LineTable(props: LineTableProps) {
  const t = useLineTable(props);
  const { rows, columns, noun, readOnly, error, fill, dupLabel, busy, message, setMessage, pending, setPending, removed, setRemoved, closeCtx, ctxAnchor, pasteOpen, setPasteOpen, pasteText, setPasteText, fromFile, setFromFile, selecting, phone, askDelete, setAskDelete, parentLabel, addFromFile, addPasted, setCell, ctxRow, phonePicker, rowLabel, undo, pickedRows, bulkDelete, editing, setEditing, moreOpen, setNoteGone, numberFor, firstLine, valuesOf, phoneRows, editingRow, editingAt, editingParent, makeItem, saveLine, addedNote, undoAdded, act, actionsFor } = t;
  return (
    // Fill: the table grows with its items up to the window's height, then only the rows scroll (the window and the
    // boxes around it may shrink: min-h-0). It never gets shorter than 20rem (tools, head, about four rows, the
    // totals): a window shorter than that scrolls as a whole instead of squeezing the rows away.
    <div className={cn("flex flex-col gap-2", fill && "md:min-h-80 md:flex-1")}>
      {phone ? (
        // A phone: Find · + · ⋯ (or Select's top) stay on top while the window scrolls, flush with its top edge
        // (-top-5: over the window's own 20px padding, so no row shows above them).
        (!readOnly || selecting || phonePicker.error) && (
          <div className={cn("flex flex-col gap-2 empty:hidden", fill && "sticky -top-5 z-20 -mx-4 -mt-1 bg-surface px-4 pt-1 pb-2 shadow-[0_1px_0_var(--color-line)]")}>
            {selecting ? <PhoneSelectTop t={t} /> : <PhoneTools t={t} />}
            {phonePicker.error && (
              <p role="alert" className="text-xs text-bad">
                {phonePicker.error}
              </p>
            )}
          </div>
        )
      ) : (
      <LineTools t={t} />
      )}
      {moreOpen && <MoreWays t={t} />}

      {fromFile && (
        <FilePanel
          file={fromFile.file}
          read={fromFile.read}
          noun={noun}
          already={rows.length}
          busy={busy === "entry"}
          onAdd={() => void addFromFile(fromFile.read)}
          onCancel={() => setFromFile(null)}
          dupLabel={dupLabel}
        />
      )}

      {pasteOpen && (
        <PastePanel
          text={pasteText}
          setText={setPasteText}
          noun={noun}
          onAdd={(items) => void addPasted(items)}
          onCancel={() => setPasteOpen(false)}
          dupLabel={dupLabel}
          busy={busy === "entry"}
        />
      )}

      <SelectionBar t={t} />

      {phone ? (
        <PhoneList t={t} />
      ) : (
      // Read-only lines sit in their record's box: no frame of their own (no box in a box). Editing, the grid is framed.
      <LineGrid t={t} />
      )}

      {askDelete && (
        <ConfirmDialog
          title={`Delete ${pickedRows.length} ${pickedRows.length === 1 ? noun : `${noun}s`}?`}
          confirmLabel="Delete"
          cancelLabel="Keep them"
          danger
          busy={busy !== null}
          onCancel={() => setAskDelete(false)}
          onConfirm={() => void bulkDelete()}
        >
          {pickedRows.some((r) => !r.parentKey && rows.some((p) => p.parentKey === r.key)) ? "Their parts go with them." : undefined}
        </ConfirmDialog>
      )}
      {ctxRow && (
        <FloatingMenu anchor={ctxAnchor} onClose={closeCtx} label={rowLabel(rows.indexOf(ctxRow))} width={260} align="start">
          {actionsFor(ctxRow).map((a) => (
            <MenuItem key={a.key} icon={a.icon} onClick={() => act(a.key, ctxRow)} disabled={a.disabled} danger={a.danger} hint={a.hint}>
              {a.label}
            </MenuItem>
          ))}
        </FloatingMenu>
      )}

      {error && <p className="text-xs text-bad">{error}</p>}
      {/* Notices stay in view at the bottom of the screen: with 100+ lines the row may be far from the top. */}
      {editing && (
        <LineWindow
          title={editingRow ? rowLabel(rows.indexOf(editingRow)) : `New ${editing.at.parentKey ? "part" : noun} ${numberFor(editing.at)}`}
          sub={
            editingRow
              ? `${editingAt + 1} of ${phoneRows.length}`
              : editingParent
                ? `Under ${parentLabel(editingParent.key)} · ${firstLine(editingParent)}`
                : rows.length
                  ? `${countWords(rows, noun)} so far`
                  : undefined
          }
          progress={editingRow ? (editingAt + 1) / Math.max(1, phoneRows.length) : undefined}
          columns={columns}
          start={editingRow ? valuesOf(editingRow) : { ...initialValues(columns, editing.at.parentKey), ...editing.start }}
          row={editingRow}
          isNew={!editingRow}
          resetKey={String(editing.n)}
          hasPrev={editingAt > 0}
          hasNext={editingAt >= 0 && editingAt < phoneRows.length - 1}
          busy={busy !== null}
          added={editing.added}
          problem={message}
          reason={pending && <ReasonBox pending={pending} onCancel={() => setPending(null)} />}
          onSave={saveLine}
          usedUnits={[...new Set(rows.map((r) => r.values.unit ?? "").filter(Boolean))]}
          partOf={
            !editingRow && editingParent
              ? { no: parentLabel(editingParent.key)!, name: firstLine(editingParent), onMakeItem: makeItem }
              : undefined
          }
          nextLabel={editingParent && !editingRow ? "Add & next part" : "Add & next"}
          onClose={() => {
            setEditing(null);
            setPending(null);
            setMessage(null);
          }}
        />
      )}
      {((pending && !editing) || (message && !editing) || removed || (addedNote && !editing)) && (
        <div className="fixed inset-x-0 bottom-20 z-40 flex justify-center px-4 lg:bottom-6 lg:pl-60">
          <div className="flex w-full max-w-2xl flex-col gap-2">
            {pending && !editing && (
              <ReasonBox
                pending={pending}
                onCancel={() => {
                  setPending(null);
                  setCell(null);
                }}
              />
            )}
            {message && !editing && (
              <p role="alert" className="flex items-center justify-between gap-2 rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad shadow-pop">
                {message}
                <button type="button" onClick={() => setMessage(null)} aria-label="Close" className="text-muted">
                  <X className="size-4" />
                </button>
              </p>
            )}

            {addedNote && !editing && !removed && (
              <div role="status" className="flex items-center justify-between gap-2 rounded-lg bg-text px-3 py-2 text-sm text-surface shadow-pop">
                <span className="min-w-0 truncate">{addedNote.label}</span>
                <span className="flex shrink-0 gap-1">
                  <Button size="xs" variant="ghost" onClick={() => void undoAdded()} className="text-primary-soft hover:bg-white/10 hover:text-white">
                    Undo
                  </Button>
                  <Button size="icon-xs" variant="ghost" onClick={() => setNoteGone(true)} aria-label="Close" className="text-surface hover:bg-white/10 hover:text-white">
                    <X aria-hidden />
                  </Button>
                </span>
              </div>
            )}
            {removed && (
              <div role="status" className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm shadow-pop">
                <span>Removed {removed.label}.</span>
                <span className="flex gap-1">
                  <Button size="xs" variant="secondary" onClick={() => void undo()}>
                    Undo
                  </Button>
                  <Button size="icon-xs" variant="ghost" onClick={() => setRemoved(null)} aria-label="Close">
                    <X aria-hidden />
                  </Button>
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
