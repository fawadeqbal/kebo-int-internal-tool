"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { fxRate, toMinor } from "@kebo/money";
import {
  basisText,
  INCOTERMS,
  leadWords,
  parseWarranty,
  WARRANTY_FROM_LABEL,
  type Incoterm,
} from "@kebo/shared";
import { Button, cn, Field, Input, Select, Textarea, EmptyLine, linkClass } from "@kebo/ui";
import { SubmitButton } from "@kebo/ui/client";
import { ActionForm } from "@/components/common/action-form";
import type { ActionState } from "@/lib/actions";
import type { SupplierOption, SupplierQuoteView } from "@/lib/types-deals";
import { convertText, rateOf, rateSentence } from "@/lib/fx";
import { CurrencySelect } from "@/components/common/currency-select";
import { ChangeHint, changeCount, changedClassOf, changeKind, changeLine, changeWords, countChanges, Now, Was } from "@/components/common/change-words";
import { PANEL_FORM, PanelSection, useReportDirty, useReportLost } from "@/components/common/panel";
import { StepsFooter, StepsFrame } from "@/components/common/steps-frame";
import { ReasonSheet } from "@/components/edits/reason-chips";
import { date, money } from "@/lib/format";
import { Facts, ReviewBox } from "./deal-form-pieces";
import { NewSupplierForm } from "./new-supplier-form";
import { quickSupplierAction } from "@/features/deals/sourcing-actions";
import type { Failed } from "@/lib/failed";
import { LeadField, PartsField, WarrantyFields } from "@/components/deals/terms-fields";
import { partsProblem } from "@/components/deals/terms-model";
import { type Action, taxRateNote, BASIS_WORDS, type QuoteState, initialState, payload, OFFER_PRESETS, type AskedSupplier, type OfferStep, OFFER_PART_LABEL, STEP_ICON, offerChanges, OFFER_REASONS, CHANGE_ROW, type OfferSaved, OFFER_STEPS, lineErrors } from "./offer-form-model";
import { PortPicker, SupplierPicker, TaxChoice, JumpToError } from "./offer-form-pieces";
// What offer-work.tsx takes from here.
export { type AskedSupplier, type OfferStep, type OfferPart, OFFER_PART_LABEL, type OfferSaved } from "./offer-form-model";

/**
 * The offer's window, the same for a new offer and an edit (design 18 Nov, the inquiry's rules): the steps on the
 * left, two even columns of fields, one strong button. A new offer ends with Review and Add the offer; an edit
 * marks each change, counts them on its parts and its Save, ends with Changes, and asks why once. `only`: one part
 * in a smaller window. The lines (`lines`) and the supplier's files (`files`) are the owner's; their changes are
 * counted here (`linesChanges`, `filesAdded`) so the counts, Undo and the leave guard cover them too.
 */
export function OfferHeaderForm({
  action,
  quote,
  today,
  defaults,
  searchSuppliers,
  asked,
  onDone,
  files,
  filesAdded = [],
  onUndoFiles,
  lines,
  linesReview,
  linesCount,
  linesTotalMinor,
  linesChanges = [],
  onUndoLines,
  extra,
  note,
  footerStart,
  onAnother,
  startStep,
  step: stepAsked,
  onStep,
  only = false,
  mainCurrency,
  rates,
}: {
  action: Action;
  /** The offer being edited; null: a new one. */
  quote: SupplierQuoteView | null;
  today: string;
  mainCurrency: string;
  rates: Record<string, number>;
  /** A new offer's tax and advance: the company's defaults (Settings). */
  defaults?: { taxIncluded: boolean; taxRate: number; advancePercent?: number };
  searchSuppliers: (q: string) => Promise<SupplierOption[] | Failed>;
  /** The suppliers asked for this inquiry, offered first (design 18 Nov). */
  asked?: AskedSupplier[];
  /** Saved: the answer, the reason given and what changed. */
  onDone: (state: ActionState, saved: OfferSaved) => void;
  /** Their quotation: the files it has, and the place to add more (in the Supplier step). */
  files: ReactNode;
  /** Files added but not sent yet (an edit counts them as changes). */
  filesAdded?: string[];
  onUndoFiles?: () => void;
  /** The Prices step's lines, told the currency and tax being typed. */
  lines: (h: { currency: string; taxRate: number; taxIncluded: boolean; errors: string[] }) => ReactNode;
  /** The lines in Review (a new offer). */
  linesReview?: (h: { currency: string; taxRate: number; taxIncluded: boolean }) => ReactNode;
  /** "4 lines, 2 parts". */
  linesCount?: string;
  /** What the lines add up to now, in the offer's currency (minor units): the installments show amounts from it. */
  linesTotalMinor?: number;
  /** What changed in the lines (an edit), and Undo for them. */
  linesChanges?: string[];
  onUndoLines?: () => void;
  /** More of the saved body (a new offer's lines go in the same save). */
  /** More to send with the offer (a new offer's lines); a function gets the currency and tax as they are now. */
  extra?: Record<string, unknown> | ((h: { currency: string; taxRate: number; taxIncluded: boolean }) => Record<string, unknown>);
  /** Said above the buttons (what did not go up). */
  note?: ReactNode;
  /** Left of the buttons on the first step (Remove this offer). */
  footerStart?: ReactNode;
  /** A new offer: "Save and add another" beside Add the offer. */
  onAnother?: () => void;
  /** Where the window opens. */
  startStep?: OfferStep;
  /** The step, when the window keeps it (it opens Prices after a refused save of the lines). */
  step?: OfferStep;
  onStep?: (step: OfferStep) => void;
  /** One part in a smaller window (Edit on that box). */
  only?: boolean;
}) {
  const create = !quote;
  // How the window opens: a fresh start, with the company's usual tax and advance (Settings).
  const [start] = useState<QuoteState>(() => ({
    ...initialState(quote, today, defaults?.advancePercent ?? 30),
    ...(!quote && defaults ? { taxIncluded: defaults.taxIncluded, taxRate: String(defaults.taxRate) } : {}),
  }));
  const [s, setS] = useState<QuoteState>(start);
  // "+ New supplier" (as "+ New customer" on an inquiry): the Supplier step is the New supplier form meanwhile.
  const [adding, setAdding] = useState<string | null>(null);
  const [addingBusy, setAddingBusy] = useState(false);
  const [addedContact, setAddedContact] = useState<string | null>(null);
  const newSupplier = useRef<{ save: () => void } | null>(null);
  const set = <K extends keyof QuoteState>(k: K, v: QuoteState[K]) => setS((st) => ({ ...st, [k]: v }));
  const STEPS = OFFER_STEPS.filter((x) => x.key !== (create ? "changes" : "review"));
  const [stepOwn, setStepOwn] = useState<OfferStep>(startStep ?? (create ? "supplier" : "prices"));
  const step = stepAsked ?? stepOwn;
  const setStep = onStep ?? setStepOwn;
  const at = Math.max(0, STEPS.findIndex((x) => x.key === step));
  const last = at === STEPS.length - 1;
  const go = (k: number) => setStep(STEPS[Math.max(0, Math.min(STEPS.length - 1, k))]!.key);
  const currency = s.currency.trim().toUpperCase();
  const fx = { main: mainCurrency, rates };
  const rate = fxRate(currency, mainCurrency, mainCurrency, rates);
  const taxRate = Number(s.taxRate || 0);
  const taxIncluded = s.taxIncluded ?? false;

  // Changing the currency of an offer that has prices: convert them, or keep the numbers.
  const priced = (quote?.lines ?? []).filter((l) => Number(l.unitPrice) > 0);
  const recurrency = !!quote && currency !== quote.currency && priced.length > 0;
  const canConvert = recurrency && rateOf(fx, quote!.currency, currency) !== null;
  const sample = recurrency ? priced[0]! : null;
  const sampleTo = sample && canConvert ? convertText(String(sample.unitPrice), quote!.currency, currency, fx) : null;

  // An edit (design rules 18 Nov): each change, the save that counts them, and why — asked only when something changed.
  const fieldChanges = useMemo(() => (create ? [] : offerChanges(start, s)), [create, start, s]);
  const changedOf = (k: string) => fieldChanges.find((c) => c.key === k);
  // Added is not a change (canvas group 9): an empty field filled, a new item, a file are counted apart,
  // and only what replaced or cleared a saved value asks Why?.
  const fieldCounts = countChanges(fieldChanges);
  const linesAdded = linesChanges.filter((x) => x.startsWith("Added ")).length;
  const counts = { changed: fieldCounts.changed + linesChanges.length - linesAdded, added: fieldCounts.added + linesAdded + filesAdded.length };
  const total = counts.changed + counts.added;
  const changesIn = (k: OfferStep) =>
    k === "changes"
      ? total
      : fieldChanges.filter((c) => c.part === k).length + (k === "prices" ? linesChanges.length : 0) + (k === "supplier" ? filesAdded.length : 0);
  const [why, setWhy] = useState("");
  const needWhy = !create && counts.changed > 0;
  // Something changed: Save asks why, once, in a sheet (canvas board "Why the change? at Save").
  const canSave = create || total > 0;
  const [askWhy, setAskWhy] = useState(false);
  const formId = useId();
  const saveLabel = changeWords(counts);
  const changedNote = (k: string) => {
    const c = changedOf(k);
    return c ? <ChangeHint was={c.from} now={c.to} onUndo={() => undo(k)} /> : null;
  };
  const changedField = (k: string) => {
    const c = changedOf(k);
    return c ? changedClassOf(c.from, c.to) : undefined;
  };
  const whySheet = (
    <ReasonSheet
      open={askWhy && needWhy}
      onClose={() => setAskWhy(false)}
      choices={OFFER_REASONS}
      value={why}
      onChange={setWhy}
      formId={formId}
      title={counts.changed === 1 ? "Why the change?" : "Why these changes?"}
      what={`${changeCount(counts)}: ${[...fieldChanges.filter((c) => changeKind(c.from, c.to) !== "added").map((c) => changeLine(c.label, c.from, c.to)), ...linesChanges].slice(0, 2).join(" · ")}`}
      saveLabel={saveLabel}
    />
  );
  const undo = (k: string) => {
    const back: Partial<QuoteState> =
      k === "tax"
        ? { taxIncluded: start.taxIncluded, taxRate: start.taxRate }
        : k === "lead"
          ? { leadDays: start.leadDays, leadFrom: start.leadFrom, leadTime: start.leadTime }
          : // The supplier's change (its key in history saved before R3 of the rename: "factory").
            k === "supplier"
            ? { supplier: start.supplier }
            : k === "warrantyMonths"
            ? { warrantyMonths: start.warrantyMonths, warrantyFrom: start.warrantyFrom }
            : { [k]: start[k as keyof QuoteState] };
    setS((x) => ({ ...x, ...back }));
  };

  // Leaving without saving (design rules 18 Nov): nothing changed → it just closes; else what would be lost.
  const reportDirty = useReportDirty();
  const reportLost = useReportLost();
  const lost = create
    ? [
        s.supplier ? `Supplier: ${s.supplier.name}` : null,
        linesCount && linesCount !== "no lines yet" ? `Items: ${linesCount}` : null,
        filesAdded.length ? `Files: ${filesAdded.join(", ")}` : null,
      ].filter((x): x is string => !!x)
    : [...fieldChanges.map((c) => changeLine(c.label, c.from, c.to)), ...linesChanges.slice(0, 4), ...filesAdded.map((f) => `File to add: ${f}`)];
  const lostKey = lost.join("\n");
  useEffect(() => {
    reportLost(
      lost.length ? (create ? { title: "Close without saving?", text: "This new offer isn’t saved yet. These will be lost:", lines: lost } : { lines: lost.slice(0, 6) }) : null,
    );
    // The form knows what changed: never leave it to the window comparing what is on screen (moving to another
    // step is not a change).
    reportDirty(lost.length > 0);
    return () => reportDirty(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the words, not the list's identity
  }, [lostKey, create, reportLost, reportDirty]);

  // The payment's parts: what 100% is when the offer has lines, and what stops a save.
  const totalText = quote && Number(quote.supplierTotal) > 0 ? money(quote.supplierTotal, quote.currency) : null;
  const [partsTried, setPartsTried] = useState(false);
  const partsBad = partsProblem(s.parts);
  const daysTyped = s.leadDays.trim() !== "";
  // An older offer's words the form read its days or months from, said under the field.
  const leadWordsWere = quote && quote.leadDays === null && quote.leadTime && !s.leadTime ? quote.leadTime : null;
  const warrantyWordsWere = quote && quote.warrantyMonths === null && quote.warranty && parseWarranty(quote.warranty) ? quote.warranty : null;

  // The one steps footer (StepsFooter): ‹ Back (or a note), Cancel, a quiet jump, Next — or the strong save.
  const footer = step === "supplier" && adding !== null ? (
    <StepsFooter
      cancel={false}
      onBack={() => setAdding(null)}
      backLabel="Back to search"
      save={{ label: addingBusy ? "Adding…" : "Add and use", busy: addingBusy, onClick: () => newSupplier.current?.save() }}
    />
  ) : create ? (
    <StepsFooter
      onBack={!only && at > 0 ? () => go(at - 1) : null}
      start={footerStart}
      jump={at < STEPS.length - 2 ? { label: "Review", onClick: () => setStep("review") } : null}
      // Leaving the payment step says at once if its parts add up to more than 100%, not only at the last save (S-08).
      onNext={
        step === "review"
          ? null
          : () => {
              if (step === "terms") setPartsTried(true);
              go(at + 1);
            }
      }
      nextLabel={at === STEPS.length - 2 ? "Review" : undefined}
      save={{
        label: "Add the offer",
        also: onAnother && (
          <SubmitButton variant="ghost" pendingText="Saving…" onClick={() => onAnother()} className="max-md:hidden">
            Save and add another
          </SubmitButton>
        ),
      }}
    />
  ) : (
    <>
      {whySheet}
      <StepsFooter
        onBack={!only && at > 0 ? () => go(at - 1) : null}
        start={footerStart}
        jump={at < STEPS.length - 2 ? { label: `Changes${total ? ` · ${total}` : ""}`, onClick: () => setStep("changes") } : null}
        onNext={only || step === "changes" ? null : () => go(at + 1)}
        save={{ label: saveLabel, disabled: !canSave }}
      />
    </>
  );

  const h = { currency: currency || mainCurrency, taxRate, taxIncluded };
  const grid = "md:grid-cols-2 md:gap-x-5 md:gap-y-4";
  const day = (d: string) => (d ? date(d) : "—");

  return (
    <ActionForm
      id={formId}
      action={action}
      onDone={(st) => onDone(st, { reason: why.trim() || undefined, changes: fieldChanges })}
      className={cn(PANEL_FORM, "min-h-0 gap-0")}
      keepFields
      showSuccess={false}
      beforeSend={() => {
        // Saved from Review (new) or Changes (all parts) only: Enter on a step goes on to the next one.
        if (!only && !last) {
          go(at + 1);
          return false;
        }
        if (partsBad) {
          setPartsTried(true);
          setStep("terms");
          document.getElementById("fq-parts")?.scrollIntoView?.({ block: "center" });
          return false;
        }
        // Nothing changed: nothing to save; something changed: why, first — asked here, once.
        if (needWhy && !why.trim()) {
          setAskWhy(true);
          return false;
        }
        setAskWhy(false);
        return canSave;
      }}
    >
      {(st) => (
        <>
          <input type="hidden" name="payload" value={JSON.stringify({ ...payload(s, canConvert), ...(typeof extra === "function" ? extra(h) : extra) })} />
          {needWhy && why.trim() && <input type="hidden" name="reason" value={why.trim()} />}
          {/* The supplier's name, for the note after saving ("Offer from Jinan Pharma Machinery added"). */}
          <input type="hidden" name="supplierLabel" value={s.supplier?.name ?? ""} />
          <StepsFrame
            steps={STEPS.map((x, k) => ({
              key: x.key,
              label: x.label,
              icon: STEP_ICON[x.key],
              // Ticked only when it has what Save needs: a supplier, a plan that adds up (review 24 Nov, S-08).
              done: create && k < at && !(x.key === "supplier" ? !s.supplier : x.key === "terms" ? !!partsBad : false),
              count: create ? undefined : changesIn(x.key) || undefined,
              apart: x.key === "review" || x.key === "changes",
            }))}
            at={step}
            onGo={setStep}
            single={only}
            fill={step === "prices"}
            footer={footer}
          >
            {/* A refused field on another part: every step, at that one. */}
            <JumpToError st={st} onJump={setStep} />

            {step === "supplier" && adding !== null && (
              <NewSupplierForm
                initialName={adding}
                add={quickSupplierAction}
                search={searchSuppliers}
                onReady={(api) => {
                  newSupplier.current = api;
                }}
                onBusy={setAddingBusy}
                onUse={(f) => {
                  setAdding(null);
                  setAddedContact(f.contactPerson);
                  set("supplier", { id: f.id, name: f.name });
                }}
              />
            )}
            {step === "supplier" && adding === null && (
              <PanelSection quiet title="Who sent it, and when" first className={grid}>
                <Field
                  label="Supplier"
                  htmlFor="supplier"
                  required
                  error={st.errors?.supplierId ?? st.errors?.newSupplierName}
                  className={cn("md:col-span-2", changedField("supplier"))}
                >
                  <SupplierPicker value={s.supplier} search={searchSuppliers} asked={asked} error={st.errors?.supplierId} onChange={(f) => set("supplier", f)} onNew={setAdding} contact={addedContact} />
                  {changedNote("supplier")}
                </Field>
                <Field label="Received on" htmlFor="receivedOn" required error={st.errors?.receivedOn} className={changedField("receivedOn")}>
                  <Input id="receivedOn" type="date" value={s.receivedOn} max={today} onChange={(e) => set("receivedOn", e.target.value)} />
                  {changedNote("receivedOn")}
                </Field>
                <Field label="Valid until" htmlFor="validUntil" optional error={st.errors?.validUntil} className={changedField("validUntil")}>
                  <Input id="validUntil" type="date" value={s.validUntil} onChange={(e) => set("validUntil", e.target.value)} />
                  {changedNote("validUntil")}
                </Field>
                <Field label="Their reference" htmlFor="reference" optional error={st.errors?.reference} className={changedField("reference")}>
                  <Input id="reference" value={s.reference} onChange={(e) => set("reference", e.target.value)} maxLength={80} />
                  {changedNote("reference")}
                </Field>
                <div className="min-w-0 md:col-span-2">{files}</div>
              </PanelSection>
            )}

            {step === "prices" && (
              <>
                <PanelSection quiet title="Currency and tax" first className={grid}>
                  <Field
                    label="Currency"
                    htmlFor="currency"
                    error={st.errors?.currency}
                    hint={rate === null ? `No exchange rate for ${currency} in Settings` : (rateSentence(fx, mainCurrency, currency) ?? undefined)}
                    className={changedField("currency")}
                  >
                    <CurrencySelect id="currency" value={s.currency} onChange={(e) => set("currency", e.target.value)} />
                    {changedNote("currency")}
                  </Field>
                  <Field label="Tax" htmlFor="fq-tax" error={st.errors?.taxRate ?? st.errors?.taxIncluded} className={changedField("tax")}>
                    <TaxChoice
                      id="fq-tax"
                      included={taxIncluded}
                      rate={s.taxRate}
                      onChange={(inc, r) => setS((x) => ({ ...x, taxIncluded: inc, taxRate: r }))}
                    />
                    {quote && taxRateNote(quote.lines, quote.taxRate, s.taxRate) && <span className="text-xs text-text-2">{taxRateNote(quote.lines, quote.taxRate, s.taxRate)}</span>}
                    {changedNote("tax")}
                  </Field>
                  {recurrency && (
                    <fieldset className="flex flex-col gap-2 rounded-lg border border-warn/30 bg-warn-soft/40 p-3 md:col-span-2">
                      <legend className="sr-only">What to do with the prices</legend>
                      <p className="text-sm font-medium">
                        Its {priced.length} price{priced.length === 1 ? " is" : "s are"} in {quote!.currency}. What should happen to {priced.length === 1 ? "it" : "them"}?
                      </p>
                      <label className={cn("flex items-start gap-2 text-sm", !canConvert && "text-muted")}>
                        <input type="radio" name="fq-convert" className="mt-1" checked={canConvert && s.convertPrices} disabled={!canConvert} onChange={() => set("convertPrices", true)} />
                        <span>
                          Convert them to {currency}
                          {canConvert ? (
                            <span className="block text-xs text-text-2">
                              At {rateSentence(fx, quote!.currency, currency)}: {sample!.description.split("\n")[0]} {quote!.currency}{" "}
                              {Number(sample!.unitPrice).toLocaleString("en-US", { minimumFractionDigits: 2 })} → {currency}{" "}
                              {Number(sampleTo).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                            </span>
                          ) : (
                            <span className="block text-xs">Add the exchange rate in Settings first.</span>
                          )}
                        </span>
                      </label>
                      <label className="flex items-start gap-2 text-sm">
                        <input type="radio" name="fq-convert" className="mt-1" checked={!canConvert || !s.convertPrices} onChange={() => set("convertPrices", false)} />
                        <span>
                          Keep the numbers
                          <span className="block text-xs text-text-2">They were typed in {currency} already; only the currency was wrong.</span>
                        </span>
                      </label>
                      {st.errors?.convertPrices && <span className="text-xs text-bad">{st.errors.convertPrices[0]}</span>}
                    </fieldset>
                  )}
                </PanelSection>
                <PanelSection quiet title="Items" fill className="sm:grid-cols-1">
                  {lines({ ...h, errors: lineErrors(st.errors) })}
                </PanelSection>
              </>
            )}

            {step === "terms" && (
              <>
                <PanelSection title="Delivery" first className={grid}>
                  <Field label="Incoterm" htmlFor="basis" error={st.errors?.basis} className={changedField("basis")}>
                    <Select id="basis" value={s.basis} onChange={(e) => set("basis", e.target.value as Incoterm | "")}>
                      <option value="">Not said</option>
                      {INCOTERMS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                          {BASIS_WORDS[t] ? ` · ${BASIS_WORDS[t]}` : ""}
                        </option>
                      ))}
                    </Select>
                    {changedNote("basis")}
                  </Field>
                  <Field label={s.basis === "EXW" ? "Town" : "Port"} htmlFor="basisPlace" optional error={st.errors?.basisPlace} className={changedField("basisPlace")}>
                    <PortPicker id="basisPlace" value={s.basisPlace} onChange={(v) => set("basisPlace", v)} exw={s.basis === "EXW"} />
                    {changedNote("basisPlace")}
                  </Field>
                  <LeadField
                    id="leadDays"
                    label="Lead time"
                    className={cn("md:col-span-2", changedField("lead"))}
                    side="supplier"
                    days={s.leadDays}
                    from={s.leadFrom}
                    onDays={(v) => set("leadDays", v)}
                    onFrom={(v) => set("leadFrom", v)}
                    error={st.errors?.leadDays ?? st.errors?.leadFrom ?? st.errors?.leadTime}
                    hint={
                      changedOf("lead") ? (
                        changedNote("lead")
                      ) : !daysTyped && s.leadTime ? (
                        <>
                          Their words: “{s.leadTime}”, kept until you type the days.{" "}
                          <button type="button" className={linkClass} onClick={() => set("leadTime", "")}>
                            Clear
                          </button>
                        </>
                      ) : leadWordsWere && daysTyped ? (
                        `Worked out from their words “${leadWordsWere}”`
                      ) : undefined
                    }
                  />
                </PanelSection>
                <PanelSection title="Payment" className={grid}>
                  <div className={cn("min-w-0 md:col-span-2", changedField("parts"))}>
                    <PartsField
                      id="fq-parts"
                      idPrefix="fq-part"
                      side="supplier"
                      rows={s.parts}
                      onChange={(rows) => set("parts", rows)}
                      presets={OFFER_PRESETS}
                      amounts={totalText}
                      totalMinor={linesTotalMinor || (quote && Number(quote.supplierTotal) > 0 ? toMinor(quote.supplierTotal) : null)}
                      currency={currency || quote?.currency}
                      error={(partsTried ? partsBad : null) ?? st.errors?.paymentParts}
                    />
                    {changedNote("parts")}
                  </div>
                  <Field label="Payment note" htmlFor="paymentTerms" optional error={st.errors?.paymentTerms} className={cn("md:col-span-2", changedField("paymentTerms"))}>
                    <Input id="paymentTerms" value={s.paymentTerms} onChange={(e) => set("paymentTerms", e.target.value)} maxLength={2000} />
                    {changedNote("paymentTerms")}
                  </Field>
                </PanelSection>
              </>
            )}

            {step === "conditions" && (
              <PanelSection quiet first title="Warranty & conditions" className={grid}>
                <div className={cn("contents", changedField("warrantyMonths"))}>
                  <WarrantyFields
                    idPrefix="fq"
                    months={s.warrantyMonths}
                    from={s.warrantyFrom}
                    covers={s.warranty}
                    onMonths={(v) => set("warrantyMonths", v)}
                    onFrom={(v) => set("warrantyFrom", v)}
                    onCovers={(v) => set("warranty", v)}
                    errors={{ months: st.errors?.warrantyMonths, from: st.errors?.warrantyFrom, covers: st.errors?.warranty }}
                    coversHint={warrantyWordsWere ? `Worked out from their words “${warrantyWordsWere}”` : undefined}
                  />
                </div>
                {(changedOf("warrantyMonths") || changedOf("warranty")) && (
                  <div className="flex flex-col gap-1 md:col-span-2">
                    {changedNote("warrantyMonths")}
                    {changedNote("warranty")}
                  </div>
                )}
                <Field label="Minimum order (MOQ)" htmlFor="moq" optional error={st.errors?.moq} className={changedField("moq")}>
                  <Input id="moq" value={s.moq} onChange={(e) => set("moq", e.target.value)} maxLength={60} />
                  {changedNote("moq")}
                </Field>
                <Field label="Notes" htmlFor="fq-notes" optional error={st.errors?.notes} className={cn("md:col-span-2", changedField("notes"))}>
                  <Textarea id="fq-notes" rows={4} value={s.notes} onChange={(e) => set("notes", e.target.value)} />
                  {changedNote("notes")}
                </Field>
              </PanelSection>
            )}

            {step === "review" && (
              <div className="flex flex-col gap-3.5">
                <div className="grid gap-3.5 md:grid-cols-2 md:items-start">
                  <ReviewBox title="Supplier" onEdit={() => setStep("supplier")}>
                    <Facts
                      rows={[
                        ["Supplier", s.supplier?.name ?? <span className="font-semibold text-bad">Not chosen yet</span>],
                        ["Received on", day(s.receivedOn)],
                        ["Valid until", day(s.validUntil)],
                        ["Their reference", s.reference.trim() || "—"],
                        ["Their quotation", filesAdded.length ? filesAdded.join(", ") : "—"],
                      ]}
                    />
                  </ReviewBox>
                  <ReviewBox title="Delivery & payment" onEdit={() => setStep("terms")}>
                    <Facts
                      rows={[
                        ["Delivery", s.basis ? basisText(s.basis, s.basisPlace) : "—"],
                        ["Lead time", daysTyped ? leadWords(Number(s.leadDays) || 0, s.leadFrom, "supplier") : s.leadTime || "—"],
                        ["Payment", s.parts.length ? s.parts.map((p) => `${p.share}%`).join(" / ") : "—"],
                        ["Payment note", s.paymentTerms.trim() || "—"],
                      ]}
                    />
                  </ReviewBox>
                </div>
                <ReviewBox title="Prices" count={[linesCount, currency, taxRate > 0 ? `tax ${taxRate}% ${taxIncluded ? "included" : "added"}` : "no tax"].filter(Boolean).join(" · ")} onEdit={() => setStep("prices")}>
                  {linesReview?.(h)}
                </ReviewBox>
                <div className="grid gap-3.5 md:grid-cols-2 md:items-start">
                  <ReviewBox title="Warranty & conditions" onEdit={() => setStep("conditions")}>
                    <Facts
                      rows={[
                        ["Warranty", s.warrantyMonths.trim() ? `${s.warrantyMonths.trim()} months from ${WARRANTY_FROM_LABEL[s.warrantyFrom]}` : "—"],
                        ["Covers", s.warranty.trim() || "—"],
                        ["Minimum order", s.moq.trim() || "—"],
                        ["Notes", s.notes.trim() || "—"],
                      ]}
                    />
                  </ReviewBox>
                </div>
              </div>
            )}

            {step === "changes" && (
              <div className="flex flex-col gap-3.5">
                {total ? (
                  <div role="table" aria-label="What changed" className="overflow-hidden rounded-xl border border-line text-md max-sm:[&>[role=row]:nth-child(2)]:border-t-0">
                    <div role="row" className={cn(CHANGE_ROW, "h-9 border-t-0 bg-surface-2 py-0 text-xs font-semibold text-text-2 max-sm:hidden")}>
                      <span role="columnheader">Part</span>
                      <span role="columnheader">What</span>
                      <span role="columnheader">Was</span>
                      <span role="columnheader">Now</span>
                      <span role="columnheader">
                        <span className="sr-only">Undo</span>
                      </span>
                    </div>
                    {fieldChanges.map((c) => (
                      <div role="row" key={c.key} className={CHANGE_ROW}>
                        <span role="cell" className="text-text-2 max-sm:hidden">
                          {OFFER_PART_LABEL[c.part]}
                        </span>
                        <span role="cell" className="min-w-0">
                          <span className="text-text-2 sm:text-text">
                            <span className="sm:hidden">{OFFER_PART_LABEL[c.part]} · </span>
                            {c.label}
                          </span>
                          <span className="block sm:hidden">
                            <Was was={c.from} /> → <Now now={c.to} />
                          </span>
                        </span>
                        <span role="cell" title={c.from} className="min-w-0 truncate max-sm:hidden">
                          <Was was={c.from} />
                        </span>
                        <span role="cell" title={c.to} className="min-w-0 truncate max-sm:hidden">
                          <Now now={c.to} />
                        </span>
                        <span role="cell" className="text-right">
                          <Button type="button" size="xs" variant="ghost" onClick={() => undo(c.key)} className="text-primary hover:text-primary" aria-label={`Undo: ${c.label}`}>
                            Undo
                          </Button>
                        </span>
                      </div>
                    ))}
                    {linesChanges.length > 0 && (
                      <div role="row" className={CHANGE_ROW}>
                        <span role="cell" className="text-text-2 max-sm:hidden">
                          Prices
                        </span>
                        <span role="cell" className="flex min-w-0 flex-col gap-0.5 sm:col-span-3">
                          <span className="text-text-2 sm:hidden">Prices</span>
                          {linesChanges.slice(0, 8).map((x) => (
                            <span key={x}>{x}</span>
                          ))}
                          {linesChanges.length > 8 && <span className="text-text-2">and {linesChanges.length - 8} more</span>}
                        </span>
                        <span role="cell" className="text-right">
                          <Button type="button" size="xs" variant="ghost" onClick={() => onUndoLines?.()} className="text-primary hover:text-primary" aria-label="Undo the changes to the items">
                            Undo
                          </Button>
                        </span>
                      </div>
                    )}
                    {filesAdded.length > 0 && (
                      <div role="row" className={CHANGE_ROW}>
                        <span role="cell" className="text-text-2 max-sm:hidden">
                          Supplier
                        </span>
                        <span role="cell" className="min-w-0 sm:col-span-3">
                          <span className="text-text-2 sm:hidden">Supplier · </span>
                          {filesAdded.length} to add: {filesAdded.join(", ")}
                        </span>
                        <span role="cell" className="text-right">
                          <Button type="button" size="xs" variant="ghost" onClick={() => onUndoFiles?.()} className="text-primary hover:text-primary" aria-label="Undo the files to add">
                            Undo
                          </Button>
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <EmptyLine>Nothing changed.</EmptyLine>
                )}
              </div>
            )}
            {note}
          </StepsFrame>
        </>
      )}
    </ActionForm>
  );
}
