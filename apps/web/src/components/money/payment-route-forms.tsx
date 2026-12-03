"use client";

import { useState } from "react";
import {
  BANK_CONTRACT_STATUS_LABEL,
  BANK_CONTRACT_STATUSES,
  CURRENCIES,
  PAYMENT_ROUTE_LABEL,
  type BalanceWhen,
  type LcTerms,
  type PaymentRoute,
} from "@kebo/shared";
import { Button, Field, Input, Select, SelectCard, SelectCardList, Textarea } from "@kebo/ui";
import { SubmitButton } from "@kebo/ui/client";
import { ActionForm } from "@/components/common/action-form";
import { ChoiceChips } from "@/components/common/choice-chips";
import { MoneyInput } from "@/components/common/money-input";
import type { ActionState } from "@/lib/actions";
import type { BankContract } from "@/lib/types-flow";

/* How the customer pays an order (its route and its terms) and the bank contract or LC behind it: the order's
   Payment tab and the money lists' payment plan use them; the order's other forms share the frame and the buttons. */

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

export const framed = "flex flex-col gap-3 rounded-lg border border-line bg-surface-2/60 p-3";

export function Actions({ save, pending, onCancel }: { save: string; pending: string; onCancel?: () => void }) {
  return (
    // Cancel, then the save, at the right (review 24 Nov, O-31: Save came first).
    <div className="flex flex-wrap justify-end gap-2">
      {onCancel && (
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      )}
      <SubmitButton size="sm" pendingText={pending}>
        {save}
      </SubmitButton>
    </div>
  );
}

/* ---------------------------------------------------------------- payment route */

const ROUTE_TEXT: Record<PaymentRoute, string> = {
  informal: "Cash in Pakistan, Alipay, WeChat or a personal account. Faster; we hold the documents until the balance is in.",
  bank_contract: "A contract through the banks: our bank sends the documents to the customer's bank, which pays when they arrive.",
  letter_of_credit: "The customer's bank opens an LC; it pays our bank against the shipping documents. Safest, slowest.",
};

/** The route's terms: informal balance before shipment or against the B/L copy; LC at sight or deferred N days. */
export interface RouteTermsValue {
  balanceWhen: BalanceWhen | null;
  lcTerms: LcTerms | null;
  lcDays: number | null;
}

/**
 * How the customer pays: three cards, one choice (bank routes only when the
 * company has bank contracts), and the route's terms. The route builds the
 * plan: changing it rebuilds the parts not paid yet.
 */
export function RouteForm({
  action,
  route,
  bankRoutes,
  onDone,
  terms,
  suggest,
  fromQuotation,
}: {
  action: Action;
  route: PaymentRoute | null;
  bankRoutes: boolean;
  onDone?: () => void;
  terms?: RouteTermsValue;
  /** The order started on this route: the one the quotation's terms implied. */
  fromQuotation?: boolean;
  /** Not chosen yet: the route the quote's terms point to, picked for the person to check. */
  suggest?: PaymentRoute | null;
}) {
  const [pick, setPick] = useState<PaymentRoute | null>(route ?? (suggest && (suggest === "informal" || bankRoutes) ? suggest : null));
  const [when, setWhen] = useState<BalanceWhen>(terms?.balanceWhen ?? "before_shipment");
  const [lcTerms, setLcTerms] = useState<LcTerms>(terms?.lcTerms ?? "at_sight");
  const [lcDays, setLcDays] = useState(terms?.lcDays ? String(terms.lcDays) : "90");
  const options = (["informal", "bank_contract", "letter_of_credit"] as const).filter((r) => r === "informal" || bankRoutes);
  const changed =
    pick !== route ||
    route === null ||
    (pick === "informal" && when !== (terms?.balanceWhen ?? "before_shipment")) ||
    (pick === "letter_of_credit" &&
      (lcTerms !== (terms?.lcTerms ?? "at_sight") || (lcTerms === "deferred" && lcDays !== String(terms?.lcDays ?? ""))));
  return (
    <ActionForm action={action} onDone={onDone} keepFields className="flex flex-col gap-3">
      <input type="hidden" name="route" value={pick ?? ""} />
      {pick === "informal" && <input type="hidden" name="balanceWhen" value={when} />}
      {pick === "letter_of_credit" && <input type="hidden" name="lcTerms" value={lcTerms} />}
      {pick === "letter_of_credit" && lcTerms === "deferred" && <input type="hidden" name="lcDays" value={lcDays} />}
      {/* The ways wrap onto the next line instead of running off the box's edge (review 24 Nov, O-31: LC was cut off). */}
      <SelectCardList label="How the customer pays" className="flex-wrap overflow-visible [&>li]:w-auto [&>li]:min-w-56 [&>li]:flex-1">
        {options.map((r) => (
          <SelectCard key={r} title={PAYMENT_ROUTE_LABEL[r]} meta={ROUTE_TEXT[r]} selected={pick === r} onSelect={() => setPick(r)} />
        ))}
      </SelectCardList>
      {pick === "informal" && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-text-2">The balance</span>
          <ChoiceChips
            label="When the balance is paid"
            value={when}
            onChange={setWhen}
            options={["before_shipment", "against_bl_copy"] as const}
            labels={{ before_shipment: "Before shipment", against_bl_copy: "Against the B/L copy" }}
          />
        </div>
      )}
      {pick === "letter_of_credit" && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-text-2">The LC pays</span>
          <ChoiceChips
            label="LC terms"
            value={lcTerms}
            onChange={setLcTerms}
            options={["at_sight", "deferred"] as const}
            labels={{ at_sight: "At sight", deferred: "Deferred" }}
          />
          {lcTerms === "deferred" && (
            <span className="flex items-center gap-2 text-text-2">
              <Input
                aria-label="Days after the documents reach their bank"
                inputMode="numeric"
                className="w-20 tabular"
                value={lcDays}
                onChange={(e) => setLcDays(e.target.value.replace(/\D/g, ""))}
              />
              days after the documents reach their bank
            </span>
          )}
        </div>
      )}
      {route && (
        <p className="text-xs text-muted">
          {fromQuotation ? "From the quotation's terms. " : ""}Change it and the plan is rebuilt (payments already recorded and instalments
          changed by hand stay).
        </p>
      )}
      {/* Cancel, then the save, at the right: as every form ends (O-31). */}
      <div className="flex flex-wrap justify-end gap-2">
        {onDone && (
          <Button type="button" size="sm" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        )}
        <SubmitButton
          size="sm"
          variant="secondary"
          pendingText="Saving…"
          disabled={!pick || !changed || (pick === "letter_of_credit" && lcTerms === "deferred" && !Number(lcDays))}
        >
          Save the payment route
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

/** The bank contract or LC: number, banks, amount, dates, status. */
export function BankContractForm({
  action,
  contract,
  lc,
  currency,
  onDone,
}: {
  action: Action;
  contract: BankContract | null;
  lc: boolean;
  currency: string;
  onDone: () => void;
}) {
  const c = contract;
  const what = lc ? "LC" : "contract";
  return (
    <ActionForm action={action} onDone={onDone} className={framed}>
      {(s) => {
        const v = (k: keyof BankContract, d = "") => s.values?.[k] ?? (c?.[k] === null || c?.[k] === undefined ? d : String(c[k]));
        return (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={lc ? "LC number" : "Contract number"} htmlFor="bc-number" optional error={s.errors?.number}>
                <Input id="bc-number" name="number" maxLength={60} defaultValue={v("number")} />
              </Field>
              <Field label="Bank reference" htmlFor="bc-ref" optional hint="Ref. No. on the papers" error={s.errors?.reference}>
                <Input id="bc-ref" name="reference" maxLength={60} defaultValue={v("reference")} />
              </Field>
              <Field label="Status" htmlFor="bc-status" error={s.errors?.status}>
                <Select id="bc-status" name="status" defaultValue={v("status", "draft")}>
                  {BANK_CONTRACT_STATUSES.map((x) => (
                    <option key={x} value={x}>
                      {BANK_CONTRACT_STATUS_LABEL[x]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Amount" htmlFor="bc-amount" optional error={s.errors?.amount}>
                <div className="flex gap-2">
                  <Select name="currency" aria-label="Currency" defaultValue={v("currency", currency)} className="w-24 shrink-0">
                    {CURRENCIES.map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </Select>
                  <MoneyInput id="bc-amount" name="amount" currency={v("currency", currency)} defaultValue={v("amount")} />
                </div>
              </Field>
              <Field label="Customer's bank" htmlFor="bc-cbank" optional error={s.errors?.customerBank}>
                <Input id="bc-cbank" name="customerBank" maxLength={160} defaultValue={v("customerBank")} />
              </Field>
              <Field
                label="Customer's bank address"
                htmlFor="bc-caddr"
                optional
                hint="Under the bank on the papers"
                error={s.errors?.customerBankAddress}
                className="sm:col-span-2"
              >
                <Input id="bc-caddr" name="customerBankAddress" maxLength={300} defaultValue={v("customerBankAddress")} />
              </Field>
              <Field label="Our bank" htmlFor="bc-obank" optional error={s.errors?.ourBank}>
                <Input id="bc-obank" name="ourBank" maxLength={160} defaultValue={v("ourBank")} />
              </Field>
              <Field label="Opened on" htmlFor="bc-opened" optional error={s.errors?.openedOn}>
                <Input id="bc-opened" name="openedOn" type="date" defaultValue={v("openedOn")} />
              </Field>
              <Field label="Ship by (latest)" htmlFor="bc-ship" optional error={s.errors?.latestShipOn}>
                <Input id="bc-ship" name="latestShipOn" type="date" defaultValue={v("latestShipOn")} />
              </Field>
              <Field label={`${lc ? "LC" : "Contract"} expires`} htmlFor="bc-expires" optional error={s.errors?.expiresOn}>
                <Input id="bc-expires" name="expiresOn" type="date" defaultValue={v("expiresOn")} />
              </Field>
            </div>
            <Field label="Note" htmlFor="bc-note" optional error={s.errors?.note}>
              <Textarea id="bc-note" name="note" rows={2} className="min-h-0" defaultValue={v("note")} />
            </Field>
            <Actions save={`Save the ${what}`} pending="Saving…" onCancel={onDone} />
          </>
        );
      }}
    </ActionForm>
  );
}
