"use client";


import { type ReactNode } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import {
} from "@kebo/money";
import {
  BASIS_STEP_HINT,
  BASIS_STEP_LABEL,
  basisGap,
  basisText,
  type BasisStep,
  type Incoterm,
} from "@kebo/shared";
import { Button, cn, Input } from "@kebo/ui";
import { numberText } from "./form-rows";
import { convertText, type Fx } from "@/lib/fx";
import { CurrencySelect } from "@/components/common/currency-select";
import {
} from "@/components/deals/terms-fields";
import { type CostState, valid, type extraOf } from "./revision-model";

/** A step's check on the right of its heading: a few words (the whole sentence is in the step, and on hover). */
export function StepChip({ ok, title, children }: { ok: boolean; title?: string; children: ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-md font-semibold", ok ? "text-ok" : "text-warn")} title={title}>
      {ok ? <CheckCircle2 className="size-4 shrink-0" aria-hidden /> : <AlertTriangle className="size-4 shrink-0" aria-hidden />}
      {children}
    </span>
  );
}

/** A figure in a totals bar: small label over the amount. */
export function Fig({ label, children, strong, className }: { label: string; children: ReactNode; strong?: boolean; className?: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-text-2">{label}</dt>
      <dd className={cn("text-sm font-semibold whitespace-nowrap tabular", strong && "text-base", className)}>{children}</dd>
    </div>
  );
}

/**
 * Between the supplier's price basis and the one we sell on: the costs to add
 * (to the port, sea freight…), each in its own currency, or as a line the
 * customer sees. Warns when the basis is not said, when a cost is still empty,
 * and when the supplier's price pays for something we do not sell.
 */
export function BasisCosts({
  letter,
  supplierBasis,
  supplierPlace,
  selling,
  sellingPlace,
  currency,
  fx,
  costs,
  extra,
  asLine,
  convert,
  fmt,
  onChange,
  onAsLine,
  bare = false,
}: {
  /** Without its own frame and title (inside the price editor's card). */
  bare?: boolean;
  letter: string;
  supplierBasis: Incoterm | null;
  supplierPlace: string | null;
  selling: Incoterm;
  sellingPlace: string;
  currency: string;
  fx: Fx;
  costs: Partial<Record<BasisStep, CostState>>;
  extra: ReturnType<typeof extraOf>;
  asLine: (step: BasisStep) => boolean;
  convert: (c: CostState) => number | null;
  fmt: (minor: number) => string;
  onChange: (step: BasisStep, patch: Partial<CostState>) => void;
  onAsLine: (step: BasisStep, costMinor: number) => void;
}) {
  const ours = basisText(selling, sellingPlace.trim() || null);
  const gap = basisGap(supplierBasis, selling);
  return (
    <section aria-label={`Getting it to ${ours}`} className={cn("flex flex-col gap-2", !bare && "rounded-lg border border-line p-3")}>
      {!bare && (
        <h4 className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
          Getting it to {ours}
          <span className="text-xs font-normal text-muted">
            the supplier&apos;s price is {supplierBasis ? basisText(supplierBasis, supplierPlace) : "on an Incoterm not said"} · internal
          </span>
        </h4>
      )}
      {!gap ? (
        <p className="flex items-start gap-1.5 rounded-md bg-warn-soft px-3 py-2 text-xs text-text">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
          The offer does not say its Incoterm (EXW, FOB…), so the costs to reach {selling} cannot be worked out. Set it on Supplier offers
          (the offer's Edit), or add freight and the like as charges.
        </p>
      ) : (
        <>
          {gap.extra.length > 0 && (
            <p className="flex items-start gap-1.5 rounded-md bg-warn-soft px-3 py-2 text-xs text-text">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
              Their {supplierBasis} price already pays for {gap.extra.map((x) => BASIS_STEP_LABEL[x].toLowerCase()).join(" and ")}, which you
              do not sell on {selling}: ask them for a {selling} price, or you pay for it.
            </p>
          )}
          {gap.needed.length === 0 ? (
            <p className="flex items-center gap-1.5 text-xs text-ok">
              <CheckCircle2 className="size-3.5" aria-hidden /> Their price already covers {selling}: nothing to add.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {gap.needed.map((step) => {
                const c = costs[step] ?? { amount: "", currency: currency === "—" ? "USD" : currency, note: "" };
                const minor = convert(c);
                const filled = valid(c.amount) && Number(numberText(c.amount)) > 0;
                return (
                  <li key={step} className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_7rem_5.5rem_minmax(0,1fr)_auto] sm:items-center">
                    <span className="min-w-0">
                      <span className="block text-sm">{BASIS_STEP_LABEL[step]}</span>
                      <span className="block text-xs text-muted">{BASIS_STEP_HINT[step]}</span>
                    </span>
                    <Input size="sm"
                      aria-label={`Option ${letter}: ${BASIS_STEP_LABEL[step]} cost`}
                      inputMode="decimal"
                      className="text-right tabular"
                      placeholder={asLine(step) ? "as a charge" : "0.00"}
                      value={c.amount}
                      onChange={(e) => onChange(step, { amount: e.target.value })}
                    />
                    <CurrencySelect
                      aria-label={`Option ${letter}: ${BASIS_STEP_LABEL[step]} currency`}
                      compact
                      short
                      className="h-8"
                      value={c.currency}
                      onChange={(e) => {
                        // The amount follows the currency: CNY 3,550 → USD 500.00.
                        const to = e.target.value;
                        const amount = c.amount.trim() ? convertText(c.amount, c.currency, to, fx) : null;
                        onChange(step, { currency: to, ...(amount !== null ? { amount } : {}) });
                      }}
                    />
                    <Input size="sm"
                      aria-label={`Option ${letter}: ${BASIS_STEP_LABEL[step]} note`}
                     
                      maxLength={200}
                      value={c.note}
                      onChange={(e) => onChange(step, { note: e.target.value })}
                    />
                    <span className="flex items-center justify-end gap-2 text-xs whitespace-nowrap">
                      {filled ? (
                        minor === null ? (
                          <span className="text-warn">No rate for {c.currency}</span>
                        ) : (
                          <>
                            {c.currency !== currency && <span className="text-muted tabular">≈ {fmt(minor)}</span>}
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => onAsLine(step, minor)}
                              title="Show it to the customer as a charge of its own instead of inside the prices"
                            >
                              As a charge
                            </Button>
                          </>
                        )
                      ) : asLine(step) ? (
                        <span className="text-muted">Shown as a charge below</span>
                      ) : (
                        <span className="text-warn">Not entered yet</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {gap.needed.length > 0 && (
            <p className="text-xs text-muted">
              {extra.minor > 0 ? (
                <>
                  <span className="font-medium text-text">{fmt(extra.minor)}</span> added to Option {letter}&apos;s cost. &ldquo;Price all
                  at … %&rdquo; spreads it over the items, so the prices cover it.
                </>
              ) : (
                "Enter what each step costs (a forwarder's quote is fine): it is added to the cost and spread over the prices."
              )}
              {extra.noRate && <span className="ml-1 text-warn">There is no exchange rate for {extra.noRate} in Settings.</span>}
              {gap.needed.some((x) => asLine(x)) && (
                <span className="mt-1 block text-warn">
                  A cost shown as a charge of its own is no longer spread into the prices: price Option {letter} again (&ldquo;Price all at …
                  %&rdquo;) if you priced before moving it.
                </span>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}
