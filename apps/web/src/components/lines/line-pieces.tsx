"use client";

import { QuickReasons } from "@/components/common/choice-chips";
import { useEffect, useRef, useState, type ClipboardEvent, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import {
  Check,
  MessageCircleQuestion,
  X,
} from "lucide-react";
import { Button, cn, Input, Textarea, Badge } from "@kebo/ui";
import { parseList, type PastedItem } from "@/components/lines/paste-list";
import { FloatingMenu } from "@/components/common/floating";
import { type SheetLines } from "@/components/sheets/line-sheets";
import { UNITS } from "./units";
import { type LineValues, OTHER_UNIT, type LineColumn, pastedNumbers, type Pending } from "./line-model";

/* ---------------------------------------------------------------- pieces */

/** A box that fills its grid cell, with no frame of its own (the cell is the frame). */
export function GridInput({
  col,
  value,
  onChange,
  onPick,
  autoOpen,
  onKeyDown,
  onPaste,
  onFocus,
  onBlur,
  inputRef,
  label,
  placeholder,
  boxed,
}: {
  /** The line being typed (design rules 18 Nov): a full-size box with room around the words, a green ring on focus. */
  boxed?: boolean;
  col: LineColumn;
  value: string;
  onChange: (v: string) => void;
  /** A choice made in a dropdown (saved cells save it at once); else onChange. */
  onPick?: (v: string) => void;
  /** Open the dropdown as soon as it shows (a saved cell clicked to change). */
  autoOpen?: boolean;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onPaste?: (e: ClipboardEvent<HTMLTextAreaElement | HTMLInputElement>) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  inputRef: (el: HTMLElement | null) => void;
  label: string;
  placeholder?: string;
}) {
  const cls = cn(
    boxed
      ? "block h-[42px] w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 text-sm outline-none placeholder:text-muted/70 focus:border-primary focus:ring-[3px] focus:ring-primary/25"
      : "block h-9 w-full min-w-0 border-0 bg-transparent px-2 text-sm outline-none placeholder:text-muted/70 focus:bg-surface focus:ring-2 focus:ring-primary focus:ring-inset",
    col.align === "right" && "text-right tabular",
  );
  if (col.input === "textarea")
    return (
      <textarea
        ref={inputRef}
        aria-label={label}
        value={value}
        rows={1}
        maxLength={col.maxLength ?? 2000}
        placeholder={placeholder ?? col.placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onFocus={onFocus}
        onBlur={onBlur}
        className={cn(cls, boxed ? "min-h-[42px] resize-none py-2.5 leading-5 [field-sizing:content]" : "min-h-9 resize-none py-2 leading-5 [field-sizing:content]")}
      />
    );
  if (col.input === "unit")
    return (
      <UnitInput
        value={value}
        onChange={onChange}
        onPick={onPick ?? onChange}
        autoOpen={autoOpen}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
        inputRef={inputRef}
        label={label}
        maxLength={col.maxLength}
        className={cls}
      />
    );
  if (col.input === "select")
    return (
      <select ref={inputRef} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} onFocus={onFocus} onBlur={onBlur} className={cn(cls, "pr-6")}>
        {col.options?.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  return (
    <input
      ref={inputRef}
      aria-label={label}
      value={value}
      inputMode={col.input === "number" ? "decimal" : undefined}
      maxLength={col.maxLength}
      placeholder={placeholder ?? col.placeholder ?? col.label}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onFocus={onFocus}
      onBlur={onBlur}
      className={cls}
    />
  );
}

/**
 * The unit: a dropdown of the usual units. "Other…" turns it into a box to
 * type any unit; a unit that is not in the list shows as its own choice.
 */
export function UnitInput({
  value,
  onChange,
  onPick,
  autoOpen,
  onKeyDown,
  onFocus,
  onBlur,
  inputRef,
  label,
  maxLength,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  onPick: (v: string) => void;
  autoOpen?: boolean;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  inputRef: (el: HTMLElement | null) => void;
  label: string;
  maxLength?: number;
  className: string;
}) {
  const [typing, setTyping] = useState(false);
  const own = useRef<HTMLSelectElement | HTMLInputElement | null>(null);
  const setRef = (el: HTMLSelectElement | HTMLInputElement | null) => {
    own.current = el;
    inputRef(el);
  };
  useEffect(() => {
    const el = own.current;
    if (typing && el instanceof HTMLInputElement) {
      el.focus();
      el.select();
    } else if (autoOpen && el instanceof HTMLSelectElement) {
      try {
        el.showPicker();
      } catch {
        // Not every browser opens it from here; a click on it does.
      }
    }
  }, [typing, autoOpen]);
  if (typing)
    return (
      <input
        ref={setRef}
        aria-label={`${label} (type it)`}
        value={value}
        maxLength={maxLength ?? 20}
        placeholder="Type a unit"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !value.trim()) {
            e.preventDefault();
            setTyping(false);
            return;
          }
          onKeyDown(e);
        }}
        onFocus={onFocus}
        onBlur={onBlur}
        className={className}
      />
    );
  const known = UNITS.includes(value);
  return (
    <select
      ref={setRef}
      aria-label={label}
      value={value}
      onChange={(e) => {
        if (e.target.value === OTHER_UNIT) setTyping(true);
        else onPick(e.target.value);
      }}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      onBlur={(e) => {
        // Switching to "Other…" is not leaving the cell.
        if (e.target.value !== OTHER_UNIT && !typing) onBlur?.();
      }}
      className={cn(className, "cursor-pointer pr-5")}
    >
      {!value && <option value="">—</option>}
      {!known && value && <option value={value}>{value}</option>}
      {UNITS.map((u) => (
        <option key={u} value={u}>
          {u}
        </option>
      ))}
      <option value={OTHER_UNIT}>Other…</option>
    </select>
  );
}

export function RowMenu({ children, onClose, anchorId, label }: { children: ReactNode; onClose: () => void; anchorId: string; label: string }) {
  return (
    <FloatingMenu anchor={() => document.getElementById(anchorId)} onClose={onClose} label={label} width={240}>
      {children}
    </FloatingMenu>
  );
}

/** One of the phone Select bar's buttons: its icon over its word. */
export function SelectBarButton({ icon, children, onClick, disabled, danger }: { icon: ReactNode; children: ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-2xs font-semibold text-text active:bg-surface-2 disabled:opacity-40 [&_svg]:size-5",
        danger && "text-bad",
      )}
    >
      {icon}
      <span className="max-w-full text-center leading-tight">{children}</span>
    </button>
  );
}

export function MenuItem({
  icon,
  children,
  onClick,
  disabled,
  danger,
  hint,
  note,
  strong,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** The first thing in a phone item's sheet (Edit): bold, in the main colour. */
  strong?: boolean;
  /** Its key, shown on the right as in a desktop menu. */
  hint?: string;
  /** A word on the right on a phone too ("2.3", "from Excel, WhatsApp, email"). */
  note?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm hover:bg-surface-2 disabled:pointer-events-none disabled:opacity-40 max-sm:min-h-12 max-sm:gap-3 max-sm:text-lead [&_svg]:size-4 [&_svg]:text-muted max-sm:[&_svg]:size-5",
        danger && "border-t border-line text-bad hover:bg-bad-soft [&_svg]:text-bad",
        strong && "font-bold text-primary [&_svg]:text-primary",
      )}
    >
      {icon}
      <span className="flex-1 text-left">{children}</span>
      {note ? (
        <span className="ml-3 shrink-0 text-md text-muted">{note}</span>
      ) : (
        hint && <span className="ml-3 hidden text-xs text-muted sm:inline">{hint}</span>
      )}
    </button>
  );
}

export function ReasonBox({ pending, onCancel }: { pending: Pending; onCancel: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const go = async () => {
    setBusy(true);
    await pending.run(value.trim());
    setBusy(false);
  };
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-lg border border-info/30 bg-info-soft p-3 text-sm shadow-pop">
      <div className="flex items-start gap-2">
        <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
        <div>
          <span className="block font-medium">Why?</span>
          <span className="text-text-2">{pending.message} It is kept in the history.</span>
        </div>
      </div>
      <QuickReasons choices={pending.choices} value={value} onChange={setValue} />
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={input}
          aria-label="Reason"
          maxLength={500}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (value.trim()) void go();
            }
          }}
          className="min-w-0 flex-1 basis-56"
        />
        <Button size="sm" variant="primary" onClick={() => void go()} disabled={!value.trim() || busy}>
          {busy ? "Saving…" : "Save with this reason"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function PastePanel({
  text,
  setText,
  noun,
  onAdd,
  onCancel,
  busy,
  dupLabel,
}: {
  text: string;
  setText: (v: string) => void;
  noun: string;
  onAdd: (items: PastedItem[]) => void;
  onCancel: () => void;
  busy: boolean;
  /** "Same as 1?" for a row that looks like one here or an earlier pasted one. */
  dupLabel: (values: LineValues, earlier: { no: string; values: LineValues }[]) => string | null;
}) {
  const items = text.trim() ? parseList(text) : [];
  const nos = pastedNumbers(items);
  const vals = items.map((p) => ({ description: p.description ?? "", model: p.model ?? "" }));
  const dups = items.map((_, n) => dupLabel(vals[n]!, vals.slice(0, n).map((v, k) => ({ no: nos[k]!, values: v }))));
  const dupCount = dups.filter(Boolean).length;
  return (
    <div role="region" aria-label="Paste items" className="flex flex-col gap-2 rounded-xl border border-line bg-surface-2 p-3">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="paste-lines" className="text-sm font-semibold">
          Paste items
        </label>
        <Button size="icon-xs" variant="ghost" onClick={onCancel} aria-label="Close">
          <X aria-hidden />
        </Button>
      </div>
      <p className="text-xs text-muted">One per line.</p>
      <Textarea
        id="paste-lines"
        rows={6}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {items.length > 0 && (
        <p className="text-md text-text-2">
          {items.length} row{items.length === 1 ? "" : "s"}
          {dupCount > 0 && `, ${dupCount} may be ${dupCount === 1 ? "a duplicate" : "duplicates"}`}
        </p>
      )}
      {items.length > 0 && (
        <ol className="max-h-48 scroll-xy scroll-lg rounded-md border border-line bg-surface text-sm">
          {nos.map((no, n) => {
            const p = items[n]!;
            return (
            <li key={n} className={cn("flex justify-between gap-3 border-b border-line px-2 py-1 last:border-0", dups[n] && "bg-warn-soft/50")}>
              <span className="truncate">
                <span className="mr-2 inline-block w-8 text-xs text-muted tabular">{no}</span>
                {p.description}
                {p.model && <span className="text-muted"> · {p.model}</span>}
                {dups[n] && <Badge size="sm" tone="warn" className="ml-1.5">{dups[n]}</Badge>}
              </span>
              <span className="shrink-0 text-muted tabular">{p.quantity ? `${p.quantity} ${p.unit}`.trim() : "no quantity"}</span>
            </li>
            );
          })}
        </ol>
      )}
      <div className="flex justify-end">
        <Button size="sm" variant="primary" onClick={() => onAdd(items)} disabled={!items.length || busy}>
          <Check aria-hidden /> {busy ? "Adding…" : `Add ${items.length || ""} ${noun}${items.length === 1 ? "" : "s"}`}
        </Button>
      </div>
    </div>
  );
}

/** The rows of an uploaded file, to look at before they are added (the good ones; each problem says why). */
export function FilePanel({
  file,
  read,
  noun,
  already,
  busy,
  onAdd,
  onCancel,
  dupLabel,
}: {
  dupLabel: (values: LineValues, earlier: { no: string; values: LineValues }[]) => string | null;
  file: string;
  read: SheetLines;
  noun: string;
  /** Lines already here: the new ones go after them. */
  already: number;
  busy: boolean;
  onAdd: () => void;
  onCancel: () => void;
}) {
  const good = read.lines.filter((l) => !l.problem).length;
  const bad = read.lines.length - good;
  const plural = (k: number) => `${k} ${noun}${k === 1 ? "" : "s"}`;
  const dups = read.lines.map((l, n) =>
    l.problem ? null : dupLabel(l.values, read.lines.slice(0, n).filter((x) => !x.problem).map((x) => ({ no: x.no, values: x.values }))),
  );
  const dupCount = dups.filter(Boolean).length;
  return (
    <div role="region" aria-label={`Items from ${file}`} className="flex flex-col gap-2 rounded-xl border border-primary/30 bg-primary-soft/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm">
          <b className="font-semibold">From your file: {file}</b>
          {!read.error && (
            <span className="text-text-2">
              {" "}· {read.lines.length} row{read.lines.length === 1 ? "" : "s"}
              {dupCount > 0 && `, ${dupCount} may be ${dupCount === 1 ? "a duplicate" : "duplicates"}`}
            </span>
          )}
        </p>
        <Button size="icon-xs" variant="ghost" onClick={onCancel} aria-label="Close">
          <X aria-hidden />
        </Button>
      </div>
      {read.error ? (
        <p className="text-sm text-bad">{read.error}</p>
      ) : (
        <>
          <p className="text-xs text-text-2">
            {plural(good)} to add{already ? `, after the ${already} already here` : ""}.
            {bad > 0 && <span className="text-bad"> {plural(bad)} with a problem {bad === 1 ? "is" : "are"} left out: fix the file and upload it again, or type {bad === 1 ? "it" : "them"} in.</span>}
            {read.unused.length > 0 && <span className="text-muted"> Not used: {read.unused.map((h) => `“${h}”`).join(", ")}.</span>}
          </p>
          <ol className="max-h-72 scroll-xy scroll-lg rounded-md border border-line bg-surface text-sm">
            {read.lines.map((l) => (
              <li key={l.fileRow} className={cn("flex justify-between gap-3 border-b border-line px-2 py-1 last:border-0", l.problem && "bg-bad-soft/50", dups[read.lines.indexOf(l)] && "bg-warn-soft/50")}>
                <span className="min-w-0">
                  <span className="mr-2 inline-block w-8 text-xs text-muted tabular">{l.problem ? "—" : l.no}</span>
                  <span className={cn(l.partOf !== null && "pl-3")}>{(l.values.description ?? "").split("\n")[0] || <span className="text-muted">(no description)</span>}</span>
                  {l.values.model && <span className="text-muted"> · {l.values.model}</span>}
                  {dups[read.lines.indexOf(l)] && <Badge size="sm" tone="warn" className="ml-1.5">{dups[read.lines.indexOf(l)]}</Badge>}
                  {l.problem && (
                    <span className="block text-xs text-bad">
                      Row {l.fileRow}: {l.problem}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-muted tabular">{l.values.quantity ? `${l.values.quantity} ${l.values.unit ?? ""}`.trim() : ""}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {!read.error && (
        <div className="flex justify-end">
          <Button size="sm" variant="primary" onClick={onAdd} disabled={!good || busy}>
            <Check aria-hidden /> {busy ? "Adding…" : `Add ${plural(good)}`}
          </Button>
        </div>
      )}
    </div>
  );
}

/** A button of the dark bar over ticked lines. */
export function BarButton({ children, danger, className, ...props }: ComponentProps<"button"> & { danger?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-md font-semibold text-text hover:bg-surface/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:opacity-40 [&_svg]:size-4 [&_svg]:text-text-2",
        danger && "text-bad [&_svg]:text-bad",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
