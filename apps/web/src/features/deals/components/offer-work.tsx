"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { formatMinor, toMinor } from "@kebo/money";
import { ATTACHMENT_KIND_LABEL, offerTaxText, PAPER, type AttachmentKind } from "@kebo/shared";
import { Button, cn, Field, RULES, Select, Textarea, Notice, linkClass, TextButton } from "@kebo/ui";
import { toast } from "@kebo/ui/client";
import { LineTable, type LineRow } from "@/components/lines/line-table";
import { OpenPanelButton, PanelBody, SidePanel, useClosePanel, useSidePanel, WhatHappens } from "@/components/common/panel";
import { SheetFact, SheetPart } from "@/components/records/phone-items";
import { BoxFacts, RecordBox } from "@/components/common/record-box";
import { PaperFacts, PaperLayout } from "@/components/records/paper-boxes";
import { HistoryButton, type HistoryEntry } from "@/components/edits/history-button";
import { editNotes } from "@/components/edits/edit-notes";
import { ConfirmDialog } from "@/components/common/dialog";
import { changeLine } from "@/components/common/change-words";
import type { ActionState } from "@/lib/actions";
import { date as dateText, dateTime, money as amount } from "@/lib/format";
import type { SupplierOption, SupplierQuoteView, OfferFile, SourcingView } from "@/lib/types-deals";
import { send, type Staged } from "@/components/files/upload";
import { FileRow, FileZone } from "@/components/common/file-zone";
import { fileSize } from "@/lib/format";
import { OFFER_PART_LABEL, OfferHeaderForm, type AskedSupplier, type OfferPart, type OfferSaved, type OfferStep } from "./supplier-quote-form";
import { LinesExcel } from "./lines-view";
import { ItemsBox } from "@/components/records/items-box";
import { useBatchLines } from "@/components/edits/batch-lines";
import { editedMark } from "@/components/edits/edits";
import type { EditCard, EditsView } from "@/lib/types-edits";
import type { Failed } from "@/lib/failed";
import { type OfferLineActions, linesCount, LinesReview, offerRows, offerLineHandlers, newOfferLines, newLinesOf, plainAmount, lineRate, offerTotalLine, OfferTotals, offerColumns } from "./offer-lines";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;
type Items = SourcingView["items"];

/** A supplier's file is its quotation unless it is clearly something else. */
const guessOfferKind = (name: string, type: string): AttachmentKind => {
  const n = name.toLowerCase();
  if (/catalog|brochure|spec|datasheet|technical/.test(n)) return "specification";
  if (/\.(dwg|dxf|step|stp)$/.test(n) || /drawing|layout/.test(n)) return "drawing";
  if (type.startsWith("image/") && !/quot|offer|price|pi\b/.test(n)) return "photo";
  return "supplier_quote";
};

/** What every Edit on an offer's page needs to open the offer's steps window. */
export type OfferKit = {
  dealId: string;
  today: string;
  mainCurrency: string;
  rates: Record<string, number>;
  searchSuppliers: (q: string) => Promise<SupplierOption[] | Failed>;
  saveAction: Action;
  removeAction: Action;
  removeFile: OfferLineActions["removeFile"];
  items: Items;
  others: SupplierQuoteView[];
  lineActions: OfferLineActions;
  linesCard?: EditCard | null;
  /** The inquiry's number, under the window's title ("Shenjing Machinery · RFQ-2026-0007"). */
  refNo?: string;
};

/**
 * The offer's window (design rules 18 Nov): `only` opens just the part asked for — "Edit delivery & payment", 640 px
 * (the prices wide) — the rest "Edit offer", every part.
 */
export function OfferPanel({ kit, q, step, only = false, onClose }: { kit: OfferKit; q: SupplierQuoteView; step: OfferStep; only?: boolean; onClose: () => void }) {
  const one = only;
  const part = step === "review" || step === "changes" ? null : step;
  return (
    <SidePanel
      title={one && part ? `Edit ${OFFER_PART_LABEL[part].toLowerCase()}` : "Edit offer"}
      description={[q.supplier.name, kit.refNo].filter(Boolean).join(" · ")}
      onClose={onClose}
      // The payment's installments are a table (as on the order's plan): its window is as wide as the plan's.
      className={!one || part === "prices" ? RULES.window.items : part === "terms" ? RULES.window.table : RULES.window.part}
    >
      <OfferWindow {...kit} q={q} startStep={step} only={one} />
    </SidePanel>
  );
}

/**
 * Edit with its word (never a pencil alone): opens the offer's window on `step` (Supplier · Prices · Delivery &
 * payment · Warranty & conditions), only that part when `only`. `what` finishes its name for screen readers ("Edit prices").
 */
export function OfferEdit({
  kit,
  q,
  step,
  only = false,
  what,
  words,
  size = "xs",
  variant = "secondary",
}: {
  kit: OfferKit;
  q: SupplierQuoteView;
  step: OfferStep;
  only?: boolean;
  what?: string;
  words?: string;
  size?: "xs" | "sm";
  variant?: "primary" | "secondary" | "ghost";
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size={size} variant={variant} onClick={() => setOpen(true)} className={cn("tracking-normal normal-case", variant === "ghost" && "text-primary hover:text-primary")}>
        <Pencil aria-hidden />
        {words ?? (
          <>
            Edit{what && <span className="sr-only"> {what}</span>}
          </>
        )}
      </Button>
      {open && <OfferPanel kit={kit} q={q} step={step} only={only} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Edit offer from the page's ⋯ (?panel=edit-offer): every part, in steps, as the Edit offer button opened it. */
export function OfferUrlWindow({ kit, q }: { kit: OfferKit; q: SupplierQuoteView }) {
  const panel = useSidePanel("edit-offer");
  if (!panel.open) return null;
  // ?panel=edit-offer: every step; …&id=prices: that part only (an item's sheet on a phone opens it so).
  const part = panel.id === "prices" || panel.id === "terms" || panel.id === "conditions" || panel.id === "supplier" ? (panel.id as OfferPart) : panel.id === "factory" ? "supplier" : null;
  return <OfferPanel kit={kit} q={q} step={part ?? "supplier"} only={!!part} onClose={() => panel.close()} />;
}

/**
 * The offer's window, the same for a new offer and an edit (design 18 Nov, the inquiry's rules): the steps of
 * OfferHeaderForm, the supplier's own files in the Supplier step and the lines in Prices — all saved by the one Save.
 * A new offer saved opens its page (or the window starts again: Save and add another); an edit closes. Each part's
 * changes are kept with the reason, for its box's history. Removing the offer, or one of its files, asks first.
 */
function OfferWindow({
  dealId,
  q,
  today,
  mainCurrency,
  rates,
  searchSuppliers,
  saveAction,
  removeAction,
  removeFile,
  taxDefault,
  onAnother,
  items,
  others,
  lineActions,
  linesCard,
  asked,
  startStep,
  only = false,
}: {
  /** Only the step it opens on (Edit on one part). */
  only?: boolean;
  /** The customer's items (a new offer's lines can be copied from them; a line keeps which it answers). */
  items: Items;
  /** The inquiry's other offers with lines (their lines can be copied). */
  others: SupplierQuoteView[];
  lineActions: OfferLineActions;
  /** The lines' saved edits ("Edited n×"). */
  linesCard?: EditCard | null;
  /** The suppliers asked for this inquiry, first in the picker. */
  asked?: AskedSupplier[];
  /** The step it opens on. */
  startStep?: OfferStep;
  dealId: string;
  /** The offer being edited; null: a new one. */
  q: SupplierQuoteView | null;
  today: string;
  mainCurrency: string;
  rates: Record<string, number>;
  searchSuppliers: (q: string) => Promise<SupplierOption[] | Failed>;
  saveAction: Action;
  removeAction?: Action;
  removeFile?: OfferLineActions["removeFile"];
  taxDefault?: { included: boolean; rate: number; advance?: number };
  /** "Save and add another": the window starts again, empty. */
  onAnother?: () => void;
}) {
  const router = useRouter();
  const close = useClosePanel();
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<"offer" | OfferFile | null>(null);
  const [why, setWhy] = useState("");
  const [askError, setAskError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const another = useRef(false);
  const used = q?.lines.some((l) => l.used) ?? false;
  // The lines (design 18 Nov): a copy, saved with the offer by the window's one Save.
  const [step, setStep] = useState<OfferStep>(startStep ?? (q ? "prices" : "supplier"));
  const savedRows = useMemo(() => offerRows(q?.lines ?? []), [q]);
  const baseColumns = useMemo(() => offerColumns(q?.lines ?? [], q?.currency ?? mainCurrency, q?.taxRate ?? taxDefault?.rate ?? 0), [q, mainCurrency, taxDefault]);
  const batch = useBatchLines({ rows: savedRows, columns: baseColumns, plain: !used, report: false });
  // What the lines add up to now (another spec is not in it): the payment's installments show amounts from it.
  const linesTotalMinor = batch.rows.reduce((t, r) => {
    if (r.values.alternativeOfId) return t;
    const p = Number((r.values.unitPrice ?? "").replace(/,/g, ""));
    const n = Number((r.values.quantity ?? "").replace(/,/g, ""));
    return Number.isFinite(p) && Number.isFinite(n) ? t + Math.round(toMinor(p) * n) : t;
  }, 0);
  const [copyFrom, setCopyFrom] = useState("");

  // The supplier's files, sent once the offer is saved; what did not go up, said.
  const upload = async (id: string) => {
    const problems: string[] = [];
    for (const file of files) {
      const staged: Staged = { key: file.name, file, kind: guessOfferKind(file.name, file.type), note: "", progress: 0, error: null };
      const e = await send(dealId, staged, () => {}, { supplierQuoteId: id });
      if (e) problems.push(`${file.name} did not upload: ${e}`);
    }
    return problems;
  };

  // A new offer: its files and its page are seen to as soon as it is saved, here, because the page under the
  // window may change with it (the first offer takes the place of "Enter an offer") and take the window away.
  const create: Action = async (prev, form) => {
    const st = await saveAction(prev, form);
    const id = (st.data as { id?: string } | undefined)?.id;
    if (!st.ok || !id) return st;
    const problems = await upload(id);
    if (problems.length) toast({ kind: "fail", message: "The offer was saved, but not all of its files", detail: problems.join(" ") });
    if (!another.current) router.push(`/inquiries/${dealId}/offers/${id}`);
    return st;
  };

  // Saved: a new offer's window closes (or starts again); an edit's new files go up, then its changed lines,
  // then each part keeps what changed with the reason (its box's history), and the window closes.
  const done = async (st: ActionState, saved: OfferSaved) => {
    if (!q) {
      if (another.current) {
        another.current = false;
        onAnother?.();
      } else close(st);
      return;
    }
    const id = q.id;
    setError(null);
    const notes = editNotes();
    const problems = await upload(id);
    if (problems.length) {
      router.refresh();
      setFiles([]);
      setError(`The offer was saved, but: ${problems.join(" ")}`);
      return;
    }
    if (batch.dirty) {
      const r = await batch.run(offerLineHandlers(id, q, lineActions), saved.reason);
      if (!r.ok) {
        router.refresh();
        setStep("prices");
        setError(`The offer was saved, but its items were not: ${r.message} Save again to send the rest.`);
        return;
      }
      if (saved.reason || !linesCard?.first)
        await notes.keep({
          type: "supplier_quote",
          id,
          card: "lines",
          kind: saved.reason ? "edit" : "first",
          reason: saved.reason,
          changes: batch.diff.changes.slice(0, 60),
          keys: batch.diff.keys.slice(0, 500),
          lines: Object.fromEntries(Object.entries(batch.diff.byKey).slice(0, 200)),
        });
    }
    if (saved.reason)
      for (const part of ["supplier", "prices", "terms", "conditions"] as OfferPart[]) {
        const list = saved.changes.filter((c) => c.part === part);
        const added = part === "supplier" ? files.map((f) => `Added · File: ${f.name}`) : [];
        if (!list.length && !added.length) continue;
        await notes.keep({
          type: "supplier_quote",
          id,
          card: `offer.${part}`,
          kind: "edit",
          reason: saved.reason,
          changes: [...list.map((c) => changeLine(c.label, c.from, c.to)), ...added],
          keys: list.map((c) => c.key),
        });
      }
    notes.tell();
    router.refresh();
    // Saved: close without asking "Discard your change?".
    close(st);
  };

  const confirm = () =>
    start(async () => {
      setAskError(null);
      const form = new FormData();
      if (why.trim()) form.set("reason", why.trim());
      if (asking === "offer") {
        const r = await removeAction!({}, form);
        if (!r.ok) return setAskError(r.message ?? "The offer was not removed.");
        setAsking(null);
        close(r);
        router.push(`/inquiries/${dealId}/sourcing`);
        return;
      }
      if (asking) {
        const r = await removeFile!(asking.id, {}, form);
        if (!r.ok) return setAskError(r.message ?? "The file was not removed.");
        setAsking(null);
        router.refresh();
      }
    });

  // Their quotation (design 18 Nov): with who sent it and when, in the Supplier step.
  const fileRows = (
    <div className="flex flex-col gap-2">
      {(q?.files ?? []).map((f) => (
        <div key={f.id} className="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2.5 text-md">
          <span className="min-w-0 truncate">
            <a href={`/files/${f.id}?view=1`} className={linkClass}>
              {f.fileName}
            </a>
            <span className="text-text-2">
              {" "}
              · {ATTACHMENT_KIND_LABEL[f.kind]} · {dateText(f.uploadedOn)}
            </span>
          </span>
          {removeFile && (
            <TextButton tone="bad" onClick={() => (setAskError(null), setAsking(f))} className="shrink-0 font-semibold">
              Remove
            </TextButton>
          )}
        </div>
      ))}
      <FileZone label="Their quotation" compact onFiles={(list) => setFiles((x) => [...x, ...list])}>
        {files.length > 0 &&
          files.map((file, n) => (
            <FileRow
              key={`${file.name}-${n}`}
              name={file.name}
              meta={`${ATTACHMENT_KIND_LABEL[guessOfferKind(file.name, file.type)]} · ${fileSize(file.size)}`}
              actions={
                <Button size="icon-xs" variant="ghost" onClick={() => setFiles((x) => x.filter((_, k) => k !== n))} aria-label={`Remove ${file.name}`}>
                  <Trash2 aria-hidden />
                </Button>
              }
            />
          ))}
      </FileZone>
    </div>
  );

  const fromItems = (taxRate: number) =>
    items.map((it) => ({
      id: it.id,
      parentId: it.parentId,
      values: { description: it.description, model: it.model ?? "", requestedItemId: it.id, quantity: it.quantity, unit: it.unit, unitPrice: "", taxRate: String(taxRate) },
    }));
  // A new offer is for this inquiry's items: they start in the table, priced by the supplier (design 24 Nov).
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || q || batch.rows.length || !items.length) return;
    seeded.current = true;
    batch.add(newLinesOf(fromItems(taxDefault?.rate ?? 0)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when a new offer opens
  }, []);
  const count = batch.rows.length ? linesCount(batch.rows) : "no items yet";

  return (
    <PanelBody fill>
      <OfferHeaderForm
        step={step}
        onStep={setStep}
        only={only}
        startStep={startStep}
        asked={asked}
        linesCount={count}
        linesTotalMinor={linesTotalMinor}
        linesChanges={q && batch.dirty ? batch.diff.changes : []}
        onUndoLines={batch.reset}
        filesAdded={files.map((f) => f.name)}
        onUndoFiles={() => setFiles([])}
        lines={(h) => {
          const columns = offerColumns(q?.lines ?? [], h.currency || mainCurrency, h.taxRate, q?.taxRate ?? taxDefault?.rate ?? 0);
          const empty = batch.rows.length === 0;
          return (
            <div className="flex flex-col gap-3 md:min-h-0 md:flex-1">
              {used && (
                // On a phone it is one line at the top of the items instead (LineTable's notice).
                <Notice tone="info" className="shrink-0 max-sm:hidden">
                  A quotation is priced from this offer. Its own copy of the items and prices stays as it was.
                </Notice>
              )}
              <LineTable
                rows={batch.rows}
                columns={columns}
                noun="item"
                fill
                partButton={false}
                sheet={{
                  name: `Prices from ${q?.supplier.name ?? "the supplier"}`,
                  upload: !used,
                  templateRows: items.map((it) => ({ no: it.no, values: { description: it.description, model: it.model ?? "", requestedItemId: it.id, quantity: it.quantity, unit: it.unit, unitPrice: "", taxRate: String(h.taxRate) } })),
                }}
                // Copying the customer's items (design 18 Nov): with the other ways in, never inside the table.
                tools={
                  <>
                    {items.length > 0 && (
                      <Button variant="secondary" onClick={() => batch.add(newLinesOf(fromItems(h.taxRate)))}>
                        <Copy aria-hidden /> Copy customer’s items{empty ? ` · ${linesCount(items.map((it) => ({ key: it.id, parentKey: it.parentId, values: {} })))}` : ""}
                      </Button>
                    )}
                    {empty && others.length > 0 && (
                      <Select
                        compact
                        aria-label="Copy another offer’s items"
                        value={copyFrom}
                        onChange={(e) => {
                          const o = others.find((x) => x.id === e.target.value);
                          setCopyFrom("");
                          if (o)
                            batch.add(
                              newLinesOf(
                                o.lines
                                  .filter((l) => !l.alternativeOfId)
                                  .map((l) => ({ id: l.id, parentId: l.parentId, values: { description: l.description, model: l.model ?? "", requestedItemId: l.requestedItemId ?? "", quantity: l.quantity, unit: l.unit, unitPrice: "", taxRate: String(h.taxRate) } })),
                              ),
                            );
                        }}
                        className="h-8 w-auto max-w-56"
                      >
                        <option value="">Copy another offer…</option>
                        {others.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.supplier.name} ({o.lines.length})
                          </option>
                        ))}
                      </Select>
                    )}
                  </>
                }
                // A phone (design "Items on a small phone"): the other ways in under ⋯, the notice in one line, the
                // currency and tax in the caption, the customer's items this offer lacks at the end, the total in the footer.
                ways={[
                  ...(items.length > 0
                    ? [{ key: "customer", label: "Copy the customer’s items", note: String(items.length), onSelect: () => batch.add(newLinesOf(fromItems(h.taxRate))) }]
                    : []),
                  ...others.map((o) => ({
                    key: `offer-${o.id}`,
                    label: `Copy ${o.supplier.name}’s items`,
                    note: String(o.lines.filter((l) => !l.alternativeOfId).length),
                    onSelect: () =>
                      batch.add(
                        newLinesOf(
                          o.lines
                            .filter((l) => !l.alternativeOfId)
                            .map((l) => ({ id: l.id, parentId: l.parentId, values: { description: l.description, model: l.model ?? "", requestedItemId: l.requestedItemId ?? "", quantity: l.quantity, unit: l.unit, unitPrice: "", taxRate: String(h.taxRate) } })),
                        ),
                      ),
                  })),
                ]}
                notice={used ? "A quotation is priced from this offer. Its own copy of the items and prices stays as it was." : undefined}
                caption={[h.currency || mainCurrency, h.taxRate > 0 ? offerTaxText(String(h.taxRate), h.taxIncluded) : "no tax"].join(" · ")}
                suggest={(() => {
                  // The customer's items this offer does not answer yet (only when it has some of its own).
                  const answered = new Set(batch.rows.map((r) => r.values.requestedItemId).filter(Boolean));
                  const lacking = items.filter((it) => !it.parentId && !answered.has(it.id));
                  if (empty || !lacking.length || answered.size === 0) return null;
                  return {
                    text: `${lacking.length} of the customer’s items ${lacking.length === 1 ? "is" : "are"} not here yet.`,
                    label: lacking.length === 1 ? "Copy it" : "Copy them",
                    onSelect: () => batch.add(newLinesOf(fromItems(h.taxRate).filter((x) => lacking.some((it) => it.id === x.id) || lacking.some((it) => it.id === x.parentId)))),
                  };
                })()}
                total={batch.rows.length ? offerTotalLine(batch.rows, h.currency || mainCurrency, h.taxRate, q?.taxRate ?? taxDefault?.rate ?? 0, h.taxIncluded) : null}
                {...batch.local}
                footer={
                  batch.rows.length ? (
                    <OfferTotals
                      rows={batch.rows}
                      currency={h.currency || mainCurrency}
                      taxRate={h.taxRate}
                      savedRate={q?.taxRate ?? taxDefault?.rate ?? 0}
                      included={h.taxIncluded}
                      fx={{ main: mainCurrency, rates }}
                    />
                  ) : null
                }
              />
              {h.errors.length > 0 && (
                <Notice tone="bad" className="shrink-0" title={`Nothing was saved yet: fix ${h.errors.length === 1 ? "this item" : "these items"} first.`}>
                  {h.errors.map((e) => (
                    <span key={e} className="block">
                      {e}
                    </span>
                  ))}
                </Notice>
              )}
            </div>
          );
        }}
        linesReview={(h) => (
          <LinesReview
            rows={batch.rows}
            currency={h.currency || mainCurrency}
            tax={{ taxRate: h.taxRate, savedRate: q?.taxRate ?? taxDefault?.rate ?? 0, included: h.taxIncluded, fx: { main: mainCurrency, rates } }}
          />
        )}
        action={q ? saveAction : create}
        // A new offer's lines at the tax % they started with follow the offer's % as it is now.
        extra={!q && batch.rows.length ? (h) => ({ lines: newOfferLines(batch.rows, h.taxRate, taxDefault?.rate ?? 0) }) : undefined}
        quote={q}
        today={today}
        mainCurrency={mainCurrency}
        rates={rates}
        searchSuppliers={searchSuppliers}
        onDone={(st, saved) => void done(st, saved)}
        defaults={taxDefault ? { taxIncluded: taxDefault.included, taxRate: taxDefault.rate, advancePercent: taxDefault.advance } : undefined}
        files={fileRows}
        note={error && <p role="alert" className="text-sm text-bad">{error}</p>}
        onAnother={onAnother ? () => (another.current = true) : undefined}
        footerStart={
          q && removeAction && !only ? (
            <TextButton
              tone="bad"
              onClick={() => (setAskError(null), setWhy(""), setAsking("offer"))}
              aria-label="Remove this offer"
              className="inline-flex min-h-9 items-center gap-1.5 text-md font-semibold max-sm:min-w-9 max-sm:justify-center pointer-coarse:min-h-8"
            >
              <Trash2 className="size-4 max-sm:size-5" aria-hidden /> <span className="max-sm:sr-only">Remove this offer</span>
            </TextButton>
          ) : undefined
        }
      />
      {asking && q && (
        <ConfirmDialog
          title={asking === "offer" ? `Remove ${q.supplier.name}’s offer?` : `Remove ${asking.fileName}?`}
          confirmLabel={asking === "offer" ? "Remove the offer" : "Remove the file"}
          cancelLabel={asking === "offer" ? "Keep the offer" : "Keep it"}
          danger
          busy={busy}
          onCancel={() => setAsking(null)}
          onConfirm={() => (asking === "offer" && used && !why.trim() ? setAskError("Say why: a quotation is priced from this offer.") : confirm())}
        >
          <div className="flex flex-col gap-3">
            {asking === "offer" ? (
              <WhatHappens
                lines={[
                  q.lines.length
                    ? `The offer, its ${q.lines.length === 1 ? "item" : `${q.lines.length} items`} and its files are removed from this inquiry.`
                    : "The offer and its files are removed from this inquiry.",
                  "If the supplier was asked, its item goes back to “Waiting”; if not, it leaves the list.",
                  used ? "The quotation made from it keeps its own copy of the items and prices." : null,
                ]}
              />
            ) : (
              <WhatHappens lines={["The file leaves this offer. Nothing else changes."]} />
            )}
            {asking === "offer" && used && (
              <Field label="Why" htmlFor="remove-offer-why">
                <Textarea id="remove-offer-why" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} maxLength={500} />
              </Field>
            )}
            {askError && <p className="text-sm text-bad">{askError}</p>}
          </div>
        </ConfirmDialog>
      )}
    </PanelBody>
  );
}

/**
 * The offer's page (design 18 Nov, the inquiry's rules): the same boxes as its steps — Supplier and Delivery &
 * payment side by side, then Prices, then Warranty & conditions — each with its own history clock and Edit (that part only),
 * each fact once.
 */
export function OfferBoxes({
  q,
  kit,
  canEdit,
  edits,
  mainCurrency,
  historyHref,
}: {
  q: SupplierQuoteView;
  kit: OfferKit;
  canEdit: boolean;
  /** This offer's saved edits, by card. */
  edits?: EditsView;
  mainCurrency: string;
  /** "All history". */
  historyHref?: string;
}) {
  // Each box's own changes (who, when, old → new, why), newest first, then when the offer came.
  const history = (cards: string[], title: string) => {
    const entries: HistoryEntry[] = [
      ...cards
        .flatMap((c) => edits?.cards[c]?.edits ?? [])
        .sort((a, b) => b.at.localeCompare(a.at))
        .map((e) => ({ lines: e.changes, reason: e.reason, by: e.by, at: dateTime(e.at) })),
      { lines: ["Offer received"], reason: null, by: q.supplier.name, at: dateText(q.receivedOn), start: true },
    ];
    return <HistoryButton title={title} entries={entries} allHref={historyHref} />;
  };
  const edit = (part: OfferPart, what: string) => <OfferEdit kit={kit} q={q} step={part} what={what} only variant="ghost" />;

  const rows: LineRow[] = offerRows(q.lines).map((r) => ({ ...r, badge: editedMark(edits?.cards.lines, r.key) }));
  const numbers = q.lines.map((l) => l.no);
  const columns = offerColumns(q.lines, q.currency, q.taxRate);
  // Read only, narrower: the model only when a line has one.
  const narrow: Record<string, string> = { quantity: "4rem", unit: "4rem", unitPrice: "6.5rem", taxRate: "3.5rem", total: "7.5rem" };
  const viewColumns = columns
    .filter((c) => c.key !== "model" || q.lines.some((l) => l.model))
    .map((c) => (narrow[c.key] ? { ...c, width: narrow[c.key]! } : c));
  const footer =
    q.lines.length > 0 ? (
      <OfferTotals
        rows={rows}
        currency={q.currency}
        taxRate={Number(q.taxRate)}
        included={q.taxIncluded}
        extra={q.totalCost ? ["Our cost", amount(q.totalCost, mainCurrency)] : undefined}
      />
    ) : undefined;

  const terms = PAPER.ofOffer(q);
  return (
    <PaperLayout
      party={
        <RecordBox title="Supplier" what="the supplier" canEdit={canEdit} edit={edit("supplier", "the supplier")} history={history(["offer.supplier"], "Supplier")}>
          <BoxFacts
            rows={[
              ["Supplier", q.supplier.name],
              ["Received on", dateText(q.receivedOn)],
              ["Valid until", q.validUntil ? dateText(q.validUntil) : null],
              ["Their reference", q.reference || null],
              [
                "Their quotation",
                q.files.length ? (
                  <span className="flex flex-col gap-1">
                    {q.files.map((f) => (
                      <a key={f.id} href={`/files/${f.id}?view=1`} className="font-semibold text-primary underline underline-offset-2 [overflow-wrap:anywhere]">
                        {f.fileName}
                      </a>
                    ))}
                  </span>
                ) : null,
              ],
            ]}
          />
        </RecordBox>
      }
      terms={
        <RecordBox title="Delivery & payment" what="delivery and payment" canEdit={canEdit} edit={edit("terms", "delivery and payment")} history={history(["offer.terms"], "Delivery & payment")}>
          <PaperFacts terms={terms} kind="offer" box="terms" />
        </RecordBox>
      }
      prices={
        <ItemsBox
          title="Prices"
          count={[q.lines.length ? linesCount(offerRows(q.lines)) : null, q.currency, Number(q.taxRate) > 0 ? offerTaxText(q.taxRate, q.taxIncluded) : "no tax"].filter(Boolean).join(" · ")}
          what="prices"
          canEdit={canEdit}
          edit={<OfferEdit kit={kit} q={q} step="prices" what="prices" words={q.lines.length ? undefined : "Add items"} only variant="ghost" />}
          tools={<LinesExcel name={`Prices from ${q.supplier.name}`} rows={rows} columns={columns} numbers={numbers} />}
          history={history(["lines", "offer.prices"], "Prices")}
          label={`${q.supplier.name} · prices`}
          rows={rows}
          columns={viewColumns}
          numbers={numbers}
          totals={footer}
          // A phone: the item line, read only (its model under its name, how many × the price, the amount on the right);
          // a tap shows the item, with Edit prices.
          phone={q.lines.map((l) => {
            const priced = Number(l.unitPrice) > 0;
            const minor = priced ? Math.round(toMinor(l.unitPrice) * Number(l.quantity)) : null;
            // The currency is said once, in the box's count and the totals; the sheet says it with each price.
            const amount = minor !== null ? plainAmount(minor) : null;
            const rate = lineRate(String(l.taxRate), Number(q.taxRate));
            const forItem = l.requestedItemId ? kit.items.find((it) => it.id === l.requestedItemId) : null;
            return {
              key: l.id,
              no: l.no,
              part: !!l.parentId,
              title: l.description.split("\n")[0],
              under: l.model || undefined,
              sub: (
                <>
                  {Number(l.quantity).toLocaleString("en-US")} {l.unit}
                  {priced && <> × {Number(l.unitPrice).toLocaleString("en-US", { minimumFractionDigits: 2 })}</>}
                </>
              ),
              amount: amount ?? (l.parentId ? undefined : <span className="rounded-md bg-warn-soft px-1.5 py-0.5 text-xs font-semibold text-warn">No price</span>),
              sheet: {
                sub: l.model || undefined,
                body: (
                  <>
                    <SheetPart>
                      <SheetFact label="Quantity">
                        {Number(l.quantity).toLocaleString("en-US")} {l.unit}
                      </SheetFact>
                      <SheetFact label="Unit price">{priced ? formatMinor(toMinor(l.unitPrice), q.currency) : "—"}</SheetFact>
                      {Number(q.taxRate) > 0 && (
                        <SheetFact label="Tax">
                          {rate}% · {q.taxIncluded ? "included" : "added"}
                        </SheetFact>
                      )}
                      <SheetFact label="Amount">{minor !== null ? formatMinor(minor, q.currency) : "—"}</SheetFact>
                      {forItem && <SheetFact label="For the customer’s">item {forItem.no}</SheetFact>}
                    </SheetPart>
                    {canEdit && (
                      <div className="px-4 pt-1 pb-2">
                        <OpenPanelButton panel="edit-offer" id="prices" className="w-full">
                          <Pencil aria-hidden /> Edit prices
                        </OpenPanelButton>
                      </div>
                    )}
                  </>
                ),
              },
            };
          })}
          empty="No items yet."
        />
      }
      conditions={
        <RecordBox title="Warranty & conditions" what="the warranty and conditions" canEdit={canEdit} edit={edit("conditions", "the warranty and conditions")} history={history(["offer.conditions"], "Warranty & conditions")}>
          <PaperFacts terms={terms} kind="offer" box="conditions" />
        </RecordBox>
      }
    />
  );
}

/* ---------------------------------------------------------------- add an offer */

/**
 * "Enter an offer": the New supplier offer window (design 18 Nov): Supplier · Prices · Delivery & payment · Warranty & conditions,
 * then Review and Add the offer. The suppliers asked for this inquiry come first in its picker.
 */
export function AddOfferButton({
  dealId,
  today,
  mainCurrency,
  rates,
  searchSuppliers,
  createAction,
  taxDefault,
  label = "Add an offer",
  variant = "secondary",
  size = "md",
  defaultOpen = false,
  refNo,
  items,
  others,
  lineActions,
  asked,
  inquiryTitle,
}: {
  /** The suppliers asked for this inquiry (first in the picker). */
  asked?: AskedSupplier[];
  /** The inquiry's title, under the window's title ("For RFQ-2026-0007 · Tablet press machine"). */
  inquiryTitle?: string;
  /** The customer's items and the other offers (a new offer's lines can start from them), and the line calls. */
  items: Items;
  others: SupplierQuoteView[];
  lineActions: OfferLineActions;
  /** The inquiry's number, in the window's line under the title. */
  refNo?: string;
  dealId: string;
  today: string;
  mainCurrency: string;
  rates: Record<string, number>;
  searchSuppliers: (q: string) => Promise<SupplierOption[] | Failed>;
  /** saveSupplierQuoteAction bound to the deal and null (a new offer). */
  createAction: Action;
  /** A new offer's tax and advance: the company's defaults (Settings). */
  taxDefault: { included: boolean; rate: number; advance?: number };
  label?: string;
  variant?: "primary" | "secondary" | "ghost";
  size?: "xs" | "sm" | "md";
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // "Save and add another": the window starts again, empty.
  const [round, setRound] = useState(0);
  return (
    <>
      <Button size={size} variant={variant} onClick={() => setOpen(true)}>
        <Plus aria-hidden /> {label}
      </Button>
      {open && (
        <SidePanel
          key={round}
          title="New supplier offer"
          description={refNo ? `For ${[refNo, inquiryTitle].filter(Boolean).join(" · ")}` : "Internal, never shown to the customer."}
          className={RULES.window.items}
          onClose={() => setOpen(false)}
        >
          <OfferWindow
            dealId={dealId}
            q={null}
            today={today}
            mainCurrency={mainCurrency}
            rates={rates}
            searchSuppliers={searchSuppliers}
            saveAction={createAction}
            taxDefault={taxDefault}
            onAnother={() => setRound((n) => n + 1)}
            items={items}
            others={others}
            lineActions={lineActions}
            asked={asked}
          />
        </SidePanel>
      )}
    </>
  );
}
