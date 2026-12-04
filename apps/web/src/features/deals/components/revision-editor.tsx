"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import {
  formatMinor,
  toMinor,
} from "@kebo/money";
import {
  INCOTERMS,
  leadCheck,
  leadWords,
  optionLetter,
  paymentCheck,
  warrantyCheck,
  type Incoterm,
  type OurTerms,
  type TheirTerms,
} from "@kebo/shared";
import { cn, Field, Input, Select, Textarea, Notice } from "@kebo/ui";
import { SubmitButton } from "@kebo/ui/client";
import { ActionForm } from "@/components/common/action-form";
import type { ActionState } from "@/lib/actions";
import type { QuoteOffers, RevisionDraft } from "@/lib/types-deals";
import { ErrorText } from "./form-bits";
import { numberText } from "./form-rows";
import { convertText, rateSentence, type Fx } from "@/lib/fx";
import { CurrencySelect } from "@/components/common/currency-select";
import { PANEL_FORM, PanelSection, useReportDirty, WindowFooter } from "@/components/common/panel";
import { StepsFooter, StepsFrame, type StepInfo } from "@/components/common/steps-frame";
import { PriceSheet, PriceTotals } from "./price-editor";
import { shortName } from "@/components/deals/offer-facts";
import { failedWhenRejected, isFailed, type Failed } from "@/lib/failed";
import { CheckNote, LeadInputs, PartsField, RouteChoice, WarrantyFields } from "@/components/deals/terms-fields";
import { partsProblem, rowsAsParts, wholeOf } from "@/components/deals/terms-model";
import { type Action, type QuoteStep, QUOTE_STEPS, type Section, SECTION_STEP, ROUTE_SHORT, type OptionState, type EditorState, valid, fromDraft, payload, priced, optionTotals, startMargin, pricedAll, marginOf, CUSTOMER_PRESETS, LC_PRESET, withFacts, newOption } from "./revision-model";
import { StepChip } from "./revision-pieces";
// What the quotation step and the tests take from here; the price editor imports the model and pieces itself.
export { type QuoteStep, fromDraft, payload, optionTotals, startMargin, pricedAll, marginOf, withFacts } from "./revision-model";

/**
 * The quotation's form, the same for "New quotation R1" and "Edit quotation R1", in the groups every offer,
 * quotation, order and purchase order uses (design "terms that travel"): which offers to quote (each ticked one
 * an option) · The quotation · Delivery · Payment · Warranty · Conditions. Delivery has each option's lead time
 * beside what its supplier gives; Payment is the order's plan (how they pay, the parts, a usual one in one tap);
 * where we promise more than the supplier gives, it says so before the quotation is sent. The prices are not
 * here: they have their own editor (Edit lines). The whole draft is saved.
 */
export function RevisionEditor({
  action,
  number,
  initial,
  offers: initialOffers,
  loadOffers,
  showCosts,
  submitLabel,
  onDone,
  requireChanges,
  onCancel,
  tickAll = false,
  footNote,
  stepsAt,
  only = false,
  also,
  onAllSteps,
}: {
  /** With `only`: another step shown with it, in the same window (the quotation's Delivery & payment box). */
  also?: QuoteStep;
  /** In the steps window (design "one way, any number"): the step it opens on; one Save sends every step. */
  stepsAt?: QuoteStep;
  /** Only the step it opens on (Edit on one part, design 17 Nov): no rail, Cancel and Save. */
  only?: boolean;
  /** Every step, at this one (a part's window when something to fix is in another part). */
  onAllSteps?: () => void;
  /** The window of a first revision: every supplier offer that has lines starts ticked. */
  tickAll?: boolean;
  /** The window's footer, on the left ("Once sent, a change needs a new revision."). */
  footNote?: ReactNode;
  action: Action;
  number: number;
  initial: RevisionDraft;
  offers: QuoteOffers;
  /** The offers with costs in another currency (when the quotation currency changes). */
  loadOffers?: (currency: string) => Promise<QuoteOffers | Failed | null>;
  showCosts: boolean;
  submitLabel: string;
  /** Saved: given the answer, so a window can close without asking "Discard your change?". */
  onDone?: (state: ActionState) => void;
  /** Saving needs a change (editing an existing draft). */
  requireChanges?: boolean;
  onCancel?: () => void;
}) {
  // The window of a first revision quotes every offer that has lines; the person unticks what they do not want.
  const [opened] = useState(() => {
    const st = fromDraft(initial);
    if (!tickAll) return withFacts(st);
    const has = new Set(st.options.map((o) => o.supplierQuoteId));
    const more = initialOffers.offers
      .filter((o) => !has.has(o.supplierQuoteId) && o.lines.length > 0)
      .map((o) => newOption(o, priced(o.lines, {}, initialOffers.defaultMargin)));
    return withFacts({ ...st, options: [...st.options, ...more] });
  });
  const [s, setS] = useState<EditorState>(opened.state);
  const [saved, setSaved] = useState(() => JSON.stringify(opened.state));
  const [offers, setOffers] = useState(initialOffers);
  // The box starts with the margin the options have (the last revision's, or the usual one on a first quotation).
  const [margin, setMargin] = useState(() => startMargin(opened.state, initialOffers));
  /** The margin every ticked offer was last priced at from the box in this window (said under it). */
  const [pricedAt, setPricedAt] = useState<number | null>(null);
  const [partsTried, setPartsTried] = useState(false);
  const [step, setStep] = useState<QuoteStep | null>(stepsAt ?? null);
  const [active, setActive] = useState(0);
  // Which sections each step holds (the offers to quote are not a step: a quotation is one offer's).
  // `only` with `also` (Delivery & payment): both steps' sections, one under the other.
  const shownSteps = only && also && step === stepsAt ? [step, also] : [step];
  const show = (section: Section) => !step || (section !== "options" && shownSteps.includes(SECTION_STEP[section]));
  const stepAt = step ? QUOTE_STEPS.findIndex((x) => x.key === step) : 0;
  const dirty = JSON.stringify(s) !== saved;
  // The editor knows what changed: never leave it to the window comparing what is on screen (moving to another
  // step is not a change).
  const reportDirty = useReportDirty();
  useEffect(() => {
    reportDirty(dirty);
    return () => reportDirty(null);
  }, [dirty, reportDirty]);
  const set = <K extends keyof EditorState>(k: K, v: EditorState[K]) => setS((st) => ({ ...st, [k]: v }));
  const setOption = (key: string, patch: Partial<OptionState>) =>
    setS((st) => ({ ...st, options: st.options.map((o) => (o.key === key ? { ...o, ...patch } : o)) }));
  // A first revision says where a value came from, for as long as it still shows that value.
  const fromCustomer = initial.from?.currency === "customer" && s.currency.trim().toUpperCase() === initial.currency;
  const fromLast = initial.from?.delivery === "last_quotation";
  const lastWords = `from the last quotation to ${initial.from?.customer ?? "this customer"}${initial.from?.lastQuotation ? ` (${initial.from.lastQuotation})` : ""}`;

  const currency = /^[A-Za-z]{3}$/.test(s.currency.trim()) ? s.currency.trim().toUpperCase() : "—";
  const fmt = (minor: number) => formatMinor(minor, currency);
  const marginNumber = Number(numberText(margin));
  const marginOk = marginOf(margin) !== null;
  /**
   * The margin box: a margin typed there prices every ticked offer at once, so the totals beside each offer
   * are the ones that will be saved.
   */
  const priceEveryOffer = (text: string) => {
    setMargin(text);
    const m = marginOf(text);
    if (m === null) return;
    // The offers' costs still in another currency (their read in this one failed): a margin on them would save
    // prices in the wrong currency, so none are set, and the note says why.
    if (offers.currency !== s.currency) {
      setConverted({ ok: false, text: `The offers' costs are still in ${offers.currency}, so the margin cannot price them in ${s.currency}. Change the currency again to try once more.` });
      return;
    }
    setS((st) => ({ ...st, options: pricedAll(st, offers, m) }));
    setPricedAt(m);
  };
  const totalsOf = (o: OptionState) => optionTotals(o, offers, s.incoterm, currency);

  // The list keeps the order it opened with (options A, B… first, then the other offers), so a tick never moves a row.
  const [firstOrder] = useState(() => s.options.map((o) => o.supplierQuoteId));
  const place = (id: string) => {
    const i = firstOrder.indexOf(id);
    return i < 0 ? firstOrder.length : i;
  };
  const listed = [...offers.offers].sort((a, b) => place(a.supplierQuoteId) - place(b.supplierQuoteId));
  const addOption = (supplierQuoteId: string | null) => {
    const offer = offers.offers.find((o) => o.supplierQuoteId === supplierQuoteId);
    const lines = offer?.lines ?? offers.items.map((i) => ({ ...i, requestedItemId: i.id, answersNo: i.no, unitCost: null }));
    // Costs still in another currency (see priceEveryOffer): added without prices, to be typed.
    const prices = offers.currency !== s.currency ? {} : priced(lines, {}, marginOk ? marginNumber : offers.defaultMargin);
    setS((st) => ({ ...st, options: [...st.options, offer ? newOption(offer, prices) : { ...newOption(null, prices) }] }));
  };

  const fx: Fx = { main: offers.mainCurrency, rates: offers.rates };
  /** The note under the currency after a change: what was converted, or why the numbers were kept. */
  const [converted, setConverted] = useState<{ text: string; ok: boolean } | null>(null);
  const typedIn = useRef<{ currency: string; options: OptionState[]; shown: string } | null>(null);
  const offersFor = useRef<string | null>(null);
  /**
   * Another currency: every price, discount and charge is converted at the
   * Settings rates (USD 1,000 → PKR 280,000), and the supplier costs are
   * fetched again in the new currency. Without a rate the numbers are kept.
   */
  const changeCurrency = async (to: string) => {
    const now = s.currency.trim().toUpperCase();
    if (to === now) return;
    // Convert from the numbers as they were typed (unless edited since), so USD → PKR → USD gives back the same cents.
    const origin =
      typedIn.current && JSON.stringify(s.options) === typedIn.current.shown
        ? typedIn.current
        : { currency: now, options: s.options, shown: "" };
    const from = origin.currency;
    const ok = from === to || convertText("1", from, to, fx) !== null;
    const c = (t: string) => (from === to ? t : ok && t.trim() !== "" ? (convertText(t, from, to, fx) ?? t) : t);
    const options = (ok ? origin.options : s.options).map((o) => ({
      ...o,
      discount: c(o.discount),
      prices: Object.fromEntries(Object.entries(o.prices).map(([k, v]) => [k, c(v)])),
      charges: o.charges.map((ch) => ({ ...ch, unitPrice: c(ch.unitPrice), unitCost: c(ch.unitCost) })),
    }));
    typedIn.current = ok && from !== to ? { currency: from, options: origin.options, shown: JSON.stringify(options) } : null;
    setS((st) => ({ ...st, currency: to, options }));
    setConverted(
      ok
        ? {
            ok: true,
            text:
              from === to
                ? `Back in ${to}: the prices as they were typed.`
                : `Prices, discounts and charges converted from ${now} at ${rateSentence(fx, now, to)}.`,
          }
        : { ok: false, text: `No exchange rate between ${now} and ${to} in Settings: the numbers were kept as they are.` },
    );
    offersFor.current = to;
    if (loadOffers && to !== offers.currency) {
      const next = await loadOffers(to).catch(failedWhenRejected(`the offers' costs in ${to}`));
      // Another currency chosen meanwhile: its own read answers for it.
      if (offersFor.current !== to) return;
      // Not read: the costs shown are still in the old currency, and the note says so.
      if (isFailed(next))
        setConverted((c) => ({ ok: false, text: `${c ? `${c.text} ` : ""}Could not load ${next.what}: the costs shown are still in ${offers.currency}.` }));
      else if (next) {
        setOffers(next);
        // A margin refused while they were loading (priceEveryOffer): the note no longer holds.
        setConverted((c) => (c && !c.ok && c.text.startsWith("The offers' costs are still in") ? null : c));
      }
    }
  };

  /* ---- each option against its supplier: what we promise beside what it gives */
  const parts = rowsAsParts(s.parts);
  const partsBad = partsProblem(s.parts);
  const many = s.options.length > 1;
  const offerOf = (o: OptionState) =>
    o.supplierQuoteId ? (offers.offers.find((x) => x.supplierQuoteId === o.supplierQuoteId) ?? null) : null;
  const nameOf = (o: OptionState) => {
    const off = offerOf(o);
    return o.supplierQuoteId ? (off ? shortName(off.supplier.name) : "A removed offer") : "The customer's items";
  };
  const oursOf = (o: OptionState): OurTerms => ({
    leadDays: wholeOf(o.leadDays),
    leadFrom: o.leadFrom,
    parts,
    warrantyMonths: wholeOf(s.warrantyMonths),
    warrantyFrom: s.warrantyFrom,
    totalMinor: totalsOf(o).totals.total,
    currency,
  });
  const theirsOf = (o: OptionState): TheirTerms | null => {
    const off = offerOf(o);
    if (!off?.terms) return null;
    const c = totalsOf(o).costing;
    // What the supplier is paid: the option's cost without the costs to reach our basis (freight and the like).
    const supplierMinor = c.costMinor - c.extraCostMinor;
    return { supplier: shortName(off.supplier.name), ...off.terms, costMinor: supplierMinor > 0 ? supplierMinor : null };
  };
  const checksOf = (key: "payment" | "warranty") =>
    s.options.flatMap((o, i) => {
      const theirs = theirsOf(o);
      const c = theirs ? (key === "payment" ? paymentCheck(oursOf(o), theirs) : warrantyCheck(oursOf(o), theirs)) : null;
      return c ? [{ key: `${o.key}-${key}`, ok: c.ok, text: many ? `${optionLetter(i)} · ${c.text}` : c.text }] : [];
    });
  // The ticked offers all hand over at the same place on our basis: said under the place ("Both offers are FOB Qingdao").
  const bases = s.options.map((o) => offerOf(o)).filter((x) => x !== null);
  const sharedPlace =
    bases.length === s.options.length && bases.length > 0 && bases.every((b) => b.basis === s.incoterm && b.basisPlace && b.basisPlace === bases[0]!.basisPlace)
      ? `${bases.length === 1 ? "The offer is" : bases.length === 2 ? "Both offers are" : `All ${bases.length} offers are`} ${s.incoterm} ${bases[0]!.basisPlace}`
      : null;
  const totalsText = s.options.map((o, i) => `${many ? `${optionLetter(i)} ` : ""}${fmt(totalsOf(o).totals.total)}`).join(" · ");
  const presets = s.paymentRoute === "letter_of_credit" ? [...CUSTOMER_PRESETS, LC_PRESET] : CUSTOMER_PRESETS;

  /* ---- the steps window: each step with what it holds, and its check against the supplier */
  const shown = s.options[Math.min(active, s.options.length - 1)]!;
  const shownTotals = totalsOf(shown);
  const stepsInfo: StepInfo<QuoteStep>[] = QUOTE_STEPS.map(({ key, label }) => {
    if (key === "lines") {
      const n = shownTotals.lines.length;
      const priced = shownTotals.lines.every((l) => valid(shown.prices[l.id] ?? "") && Number(numberText(shown.prices[l.id]!)) > 0);
      return { key, label, summary: `${n} item${n === 1 ? "" : "s"} · ${fmt(shownTotals.totals.total)}`, done: n > 0 && priced };
    }
    if (key === "delivery") {
      const lead = shown.leadDays.trim() ? `${shown.leadDays.trim()} days` : shown.leadTime.trim() || null;
      return { key, label, summary: [`${s.incoterm}${s.incotermPlace.trim() ? ` ${s.incotermPlace.trim()}` : ""}`, lead].filter(Boolean).join(" · "), done: !!lead };
    }
    if (key === "payment")
      return {
        key,
        label,
        summary: [s.parts.map((x) => `${x.share || "0"}%`).join(" · "), s.paymentRoute ? ROUTE_SHORT[s.paymentRoute] : null].filter(Boolean).join(" · "),
        done: !partsBad,
      };
    return {
      key,
      label,
      summary: [s.warrantyMonths.trim() ? `${s.warrantyMonths.trim()} months` : s.warranty.trim() ? "words only" : "none", s.notes.trim() ? "notes" : null].filter(Boolean).join(" · "),
      done: !!(s.warrantyMonths.trim() || s.warranty.trim()),
    };
  });
  const stepCheck = (k: QuoteStep): ReactNode => {
    if (k === "lines") {
      const m = showCosts ? shownTotals.costing.marginPercent : null;
      return m === null ? null : <StepChip ok={m >= 0}>Margin {m.toFixed(1)}%</StepChip>;
    }
    const theirs = theirsOf(shown);
    if (!theirs) return null;
    const ours = oursOf(shown);
    const c = k === "delivery" ? leadCheck(ours, theirs) : k === "payment" ? paymentCheck(ours, theirs) : warrantyCheck(ours, theirs);
    return c ? (
      <StepChip ok={c.ok} title={c.text}>
        {c.word}
      </StepChip>
    ) : null;
  };

  return (
    <ActionForm
      action={action}
      onDone={(state) => {
        setSaved(JSON.stringify(s));
        onDone?.(state);
      }}
      beforeSend={() => {
        if (!partsBad) return true;
        setPartsTried(true);
        if (step && !shownSteps.includes("payment")) setStep("payment");
        if (only && !shownSteps.includes("payment")) onAllSteps?.();
        document.getElementById(`parts-${number}`)?.scrollIntoView?.({ block: "center" });
        return false;
      }}
      className={cn(PANEL_FORM, step && "min-h-0 gap-0")}
    >
      {(st) => {
        const sections = (
          <>
            {show("options") && (
            <PanelSection quiet={!!step} title="Options: which offers to quote" first className="sm:grid-cols-1">
              <ul className="flex flex-col divide-y divide-line rounded-xl border border-line" aria-label="Supplier offers">
                {listed.map((off) => {
                  const i = s.options.findIndex((o) => o.supplierQuoteId === off.supplierQuoteId);
                  const on = i >= 0;
                  const t = on ? totalsOf(s.options[i]!) : null;
                  const none = off.lines.length === 0;
                  const last = on && s.options.length === 1;
                  const facts = [
                    none
                      ? "No items yet: add its items on Supplier offers to quote it"
                      : `${off.coverage.missing.length ? `Does not include item ${off.coverage.missing.join(", ")}` : "Covers every item"}${off.unpriced > 0 ? ` · ${off.unpriced} without a price` : ""}`,
                    off.leadTime,
                    showCosts && off.totalCost ? `cost ${formatMinor(toMinor(off.totalCost), currency)}` : null,
                    showCosts && t && t.costing.marginPercent !== null ? `margin ${t.costing.marginPercent.toFixed(1)}%` : null,
                  ].filter(Boolean);
                  return (
                    <li key={off.supplierQuoteId}>
                      <label
                        className={cn("flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm", none && "cursor-default opacity-60")}
                        title={last ? "A quotation keeps at least one option" : undefined}
                      >
                        <input
                          type="checkbox"
                          className="size-[18px] shrink-0 accent-primary"
                          checked={on}
                          disabled={none || last}
                          onChange={() =>
                            on
                              ? setS((x) => ({ ...x, options: x.options.filter((o) => o.supplierQuoteId !== off.supplierQuoteId) }))
                              : addOption(off.supplierQuoteId)
                          }
                        />
                        <span className="w-4 shrink-0 font-bold">{on ? optionLetter(i) : ""}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold">{off.supplier.name}</span>
                          <span className="block text-xs text-text-2">{facts.join(" · ")}</span>
                        </span>
                        <span className="shrink-0 font-semibold tabular">{t ? fmt(t.totals.total) : "—"}</span>
                      </label>
                    </li>
                  );
                })}
                {(s.options.some((o) => o.supplierQuoteId === null) || offers.offers.length === 0) && (
                  <li>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm">
                      <input
                        type="checkbox"
                        className="size-[18px] shrink-0 accent-primary"
                        checked={s.options.some((o) => o.supplierQuoteId === null)}
                        disabled={s.options.length === 1 && s.options[0]!.supplierQuoteId === null}
                        onChange={() =>
                          s.options.some((o) => o.supplierQuoteId === null)
                            ? setS((x) => ({ ...x, options: x.options.filter((o) => o.supplierQuoteId !== null) }))
                            : addOption(null)
                        }
                      />
                      <span className="w-4 shrink-0 font-bold">
                        {s.options.some((o) => o.supplierQuoteId === null)
                          ? optionLetter(s.options.findIndex((o) => o.supplierQuoteId === null))
                          : ""}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold">The customer&rsquo;s items, priced by hand</span>
                        <span className="block text-xs text-text-2">No supplier prices: the items as the customer asked for them</span>
                      </span>
                    </label>
                  </li>
                )}
              </ul>
              {showCosts && (
                <div className="flex flex-col gap-1 text-md text-text-2">
                  <p className="flex flex-wrap items-center gap-2">
                    <label htmlFor={`margin-${number}`}>Price every ticked offer at</label>
                    <Input size="sm"
                      id={`margin-${number}`}
                      inputMode="decimal"
                      className="w-16 text-right tabular"
                      value={margin}
                      onChange={(e) => priceEveryOffer(e.target.value)}
                    />
                    {/* A margin, as everywhere else (profit as a share of the price), not a markup on cost (review 24 Nov). */}
                    <span>% margin: profit as a share of the price, on our landed cost. Each price can be changed after, in Edit items.</span>
                  </p>
                  {pricedAt !== null && marginOk && (
                    <p role="status" className="text-text">
                      {s.options.length === 1 ? "The offer is" : `All ${s.options.length} offers are`} priced at {pricedAt}% now: the totals
                      above are the new ones. Prices typed by hand before are replaced when you save.
                    </p>
                  )}
                  {!marginOk && margin.trim() !== "" && <p className="text-bad">Type a margin from 0 to 99.</p>}
                </div>
              )}
              {initial.options
                .map((o, i) => ({ o, i }))
                .filter(({ o }) => requireChanges && !s.options.some((x) => x.supplierQuoteId === o.supplierQuoteId))
                .map(({ o, i }) => (
                  <Notice key={o.supplierQuoteId ?? "items"} tone="todo">
                    Option {optionLetter(i)}
                    {o.supplierQuoteId
                      ? ` (${offers.offers.find((x) => x.supplierQuoteId === o.supplierQuoteId)?.supplier.name ?? "its offer"})`
                      : ""}{" "}
                    and the prices you set for it will be removed when you save.
                  </Notice>
                ))}
              <ErrorText error={st.errors?.options} />
            </PanelSection>
            )}
            {show("quotation") && (
            <PanelSection quiet={!!step} title="The quotation">
              <Field
                label="Currency"
                htmlFor={`cur-${number}`}
                error={st.errors?.currency}
                hint={
                  converted ? (
                    <span className={converted.ok ? undefined : "text-warn"}>{converted.text}</span>
                  ) : fromCustomer ? (
                    `${initial.from?.customer ?? "The customer"} is quoted in ${initial.currency} (from the customer)`
                  ) : undefined
                }
              >
                <CurrencySelect id={`cur-${number}`} value={s.currency} onChange={(e) => void changeCurrency(e.target.value)} />
              </Field>
              <Field label="Valid until" htmlFor={`valid-${number}`} error={st.errors?.validUntil}>
                <Input id={`valid-${number}`} type="date" value={s.validUntil} onChange={(e) => set("validUntil", e.target.value)} />
              </Field>
            </PanelSection>
            )}
            {step === "lines" && (
              <>
                <PriceSheet s={s} setS={setS} offers={offers} showCosts={showCosts} active={active} setActive={setActive} errors={st.errors} steps />
                <PriceTotals s={s} setS={setS} offers={offers} showCosts={showCosts} active={active} inline />
              </>
            )}
            {show("delivery") && (
            <PanelSection quiet={!!step} title="Delivery" sub="where we hand the goods over, and when" className="md:grid-cols-3">
              <Field
                label="Incoterm"
                htmlFor={`inco-${number}`}
                error={st.errors?.incoterm}
                hint={fromLast && s.incoterm === initial.incoterm ? lastWords : undefined}
              >
                <Select id={`inco-${number}`} value={s.incoterm} onChange={(e) => set("incoterm", e.target.value as Incoterm)}>
                  {INCOTERMS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label="Place"
                htmlFor={`place-${number}`}
                optional
                error={st.errors?.incotermPlace}
                hint={
                  fromLast && initial.incotermPlace && s.incotermPlace === initial.incotermPlace
                    ? lastWords
                    : sharedPlace
                }
              >
                <Input
                  id={`place-${number}`}
                  value={s.incotermPlace}
                  maxLength={80}
                  onChange={(e) => set("incotermPlace", e.target.value)}
                />
              </Field>
              <Field
                label="Port of discharge"
                htmlFor={`pod-${number}`}
                optional
                error={st.errors?.portOfDischarge}
              >
                <Input
                  id={`pod-${number}`}
                  value={s.portOfDischarge}
                  maxLength={80}
                  onChange={(e) => set("portOfDischarge", e.target.value)}
                />
              </Field>
              <div className="sm:col-span-2 md:col-span-3">
                <table className="w-full border-collapse text-sm" aria-label="Lead time of each option">
                  <thead>
                    <tr className="text-left text-xs text-text-2">
                      <th className="pb-1.5 font-medium max-md:hidden">Option</th>
                      <th className="pb-1.5 font-medium">Lead time we promise</th>
                      <th className="pb-1.5 font-medium max-md:hidden">{showCosts ? "The supplier gives" : ""}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.options.map((o, i) => {
                      const theirs = theirsOf(o);
                      const check = theirs ? leadCheck(oursOf(o), theirs) : null;
                      const off = offerOf(o);
                      const was = opened.leadWords[o.key];
                      const days = o.leadDays.trim() !== "";
                      return (
                        <tr key={o.key} className="border-t border-line align-top">
                          <th scope="row" className="py-2 pr-3 text-left font-semibold max-md:hidden md:whitespace-nowrap">
                            {optionLetter(i)} · {nameOf(o)}
                          </th>
                          <td className="py-2 md:pr-3">
                            <p className="mb-1 text-sm font-semibold md:hidden">
                              {optionLetter(i)} · {nameOf(o)}
                            </p>
                            <LeadInputs
                              id={`lead-${o.key}`}
                              daysLabel={`Option ${optionLetter(i)} lead time`}
                              side="customer"
                              days={o.leadDays}
                              from={o.leadFrom}
                              onDays={(v) => setOption(o.key, { leadDays: v })}
                              onFrom={(v) => setOption(o.key, { leadFrom: v })}
                            />
                            <p className="mt-1 text-xs text-muted">
                              {days
                                ? `Printed as “${leadWords(Number(o.leadDays) || 0, o.leadFrom, "customer")}”${was ? `, worked out from “${was}”` : ""}`
                                : o.leadTime
                                  ? `Its words: “${o.leadTime}”, kept until you type the days.`
                                  : null}
                            </p>
                            {check && (
                              <CheckNote ok={check.ok} className="mt-1.5 md:hidden">
                                {check.text}
                              </CheckNote>
                            )}
                          </td>
                          <td className="py-2 max-md:hidden">
                            {check ? (
                              <CheckNote ok={check.ok}>{check.text}</CheckNote>
                            ) : off && showCosts ? (
                              <span className="text-xs text-muted">
                                {off.leadTime ? `Their words: “${off.leadTime}”` : "Their lead time is not said"}
                              </span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <ErrorText error={st.errors?.leadDays ?? st.errors?.leadFrom} />
              </div>
              <Field
                label="Delivery conditions"
                htmlFor={`del-terms-${number}`}
                optional
                error={st.errors?.deliveryTerms}
                className="sm:col-span-2 md:col-span-3"
              >
                <Textarea
                  id={`del-terms-${number}`}
                  rows={2}
                  className="min-h-0"
                  value={s.deliveryTerms}
                  onChange={(e) => set("deliveryTerms", e.target.value)}
                />
              </Field>
            </PanelSection>
            )}
            {show("payment") && (
            <PanelSection quiet={!!step} title="Payment" sub="the plan the order starts with" className="md:grid-cols-3">
              <RouteChoice idPrefix={`route-${number}`} value={s.paymentRoute} onChange={(v) => set("paymentRoute", v)} />
              <PartsField
                id={`parts-${number}`}
                idPrefix={`part-${number}`}
                side="customer"
                rows={s.parts}
                onChange={(rows) => set("parts", rows)}
                presets={presets}
                amounts={totalsText}
                totalMinor={many ? null : totalsOf(s.options[0]!).totals.total}
                currency={currency === "—" ? undefined : currency}
                error={(partsTried ? partsBad : null) ?? st.errors?.paymentParts ?? st.errors?.depositPercent}
              />
              {checksOf("payment").map((c) => (
                <CheckNote key={c.key} ok={c.ok} className="sm:col-span-2 md:col-span-3">
                  {c.text}
                </CheckNote>
              ))}
              <Field
                label="Payment conditions"
                htmlFor={`pay-terms-${number}`}
                optional
                error={st.errors?.paymentTerms}
                className="sm:col-span-2 md:col-span-3"
              >
                <Textarea
                  id={`pay-terms-${number}`}
                  rows={2}
                  className="min-h-0"
                  value={s.paymentTerms}
                  onChange={(e) => set("paymentTerms", e.target.value)}
                />
              </Field>
            </PanelSection>
            )}
            {show("warranty") && (
            <PanelSection quiet={!!step} title="Warranty" className="md:grid-cols-3">
              <WarrantyFields
                idPrefix={`q${number}`}
                months={s.warrantyMonths}
                from={s.warrantyFrom}
                covers={s.warranty}
                onMonths={(v) => set("warrantyMonths", v)}
                onFrom={(v) => set("warrantyFrom", v)}
                onCovers={(v) => set("warranty", v)}
                errors={{ months: st.errors?.warrantyMonths, from: st.errors?.warrantyFrom, covers: st.errors?.warranty }}
                coversHint={opened.warrantyWords ? `Worked out from “${opened.warrantyWords}”` : undefined}
              />
              {checksOf("warranty").map((c) => (
                <CheckNote key={c.key} ok={c.ok} className="sm:col-span-2 md:col-span-3">
                  {c.text}
                </CheckNote>
              ))}
            </PanelSection>
            )}
            {show("conditions") && (
            <PanelSection quiet={!!step} title="Conditions" className="sm:grid-cols-1">
              <Field label="Notes" htmlFor={`notes-${number}`} optional error={st.errors?.notes}>
                <Textarea
                  id={`notes-${number}`}
                  rows={3}
                  className="min-h-0"
                  value={s.notes}
                  onChange={(e) => set("notes", e.target.value)}
                />
              </Field>
            </PanelSection>
            )}
          </>
        );
        return (
          <>
            <input type="hidden" name="payload" value={JSON.stringify(payload(s, offers))} />
            {step ? (
              <StepsFrame
                steps={stepsInfo}
                at={step}
                onGo={setStep}
                heading={stepCheck(step)}
                single={only}
                footer={
                  <StepsFooter
                    onCancel={onCancel}
                    onBack={only || stepAt === 0 ? null : () => setStep(QUOTE_STEPS[stepAt - 1]!.key)}
                    // Save is the one strong button on the last step; before it, a quiet Save once something changed.
                    jump={!only && (!requireChanges || dirty) ? { label: "Save now" } : null}
                    onNext={only || stepAt === QUOTE_STEPS.length - 1 ? null : () => setStep(QUOTE_STEPS[stepAt + 1]!.key)}
                    save={{ label: "Save", disabled: requireChanges && !dirty }}
                  />
                }
              >
                {sections}
              </StepsFrame>
            ) : (
              <>
                {sections}
              <WindowFooter note={footNote} onCancel={onCancel}>
                <SubmitButton pendingText="Saving…" disabled={requireChanges && !dirty}>
                  <Check aria-hidden /> {submitLabel}
                </SubmitButton>
              </WindowFooter>
              </>
            )}
          </>
        );
      }}
    </ActionForm>
  );
}
