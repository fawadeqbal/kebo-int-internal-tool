"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  PARTY_TYPE_LABEL,
  PARTY_TYPES,
  UNKNOWN_COUNTRY,
} from "@kebo/shared";
import { Button, cn, Field, Input, Notice, linkClass, capsClass } from "@kebo/ui";
import { CountrySelect } from "@/components/people/country-select";
import { CurrencySelect } from "@/components/common/currency-select";
import { countryName } from "@/lib/countries";
import type { ContactOption, CustomerOption } from "@/lib/types-deals";
import type { QuickCustomer, QuickCustomerResult } from "@/features/deals/actions";
import { ChoiceChips } from "@/components/common/choice-chips";
import { failedWhenRejected, isFailed, type Failed } from "@/lib/failed";
import { noSubmit } from "./deal-form-pieces";

/**
 * "+ New customer" from the picker (design rules 18 Nov): the Customer step becomes this form, with what was typed
 * as the name. Company or individual, name and country, the main contact; More holds the rest. A customer with a
 * similar name shows above it with Use this one. The window's bottom bar has Back to search and Add and use.
 */
export function NewCustomerForm({
  initialName,
  add,
  search,
  onUse,
  onReady,
  onBusy,
}: {
  initialName: string;
  add: (v: QuickCustomer) => Promise<QuickCustomerResult>;
  search: (q: string) => Promise<CustomerOption[] | Failed>;
  onUse: (c: CustomerOption, contacts?: ContactOption[]) => void;
  /** Gives the window's Add and use its way in. */
  onReady: (api: { save: () => void }) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [q, setQ] = useState<QuickCustomer>({
    type: "company",
    name: initialName,
    country: UNKNOWN_COUNTRY,
    contact: "",
    position: "",
    email: "",
    phone: "",
    whatsapp: "",
    address: "",
    taxNo: "",
    defaultCurrency: "USD",
    initials: "",
  });
  const [sameWhatsapp, setSameWhatsapp] = useState(true);
  const [more, setMore] = useState(false);
  const [result, setResult] = useState<Extract<QuickCustomerResult, { ok: false }> | null>(null);
  const [found, setFound] = useState<{ name: string; list: CustomerOption[]; failed?: boolean }>({ name: "", list: [] });
  const set = (k: keyof QuickCustomer, value: string) => setQ((s) => ({ ...s, [k]: value }));
  const err = (k: string) => result?.errors?.[k]?.[0];
  // A contact-wide message goes where it belongs: "at least one way to reach" under Phone, not under Name (S-25).
  const contactWide = result?.errors?.contacts?.[0];
  const contactErr = (k: string) =>
    result?.errors?.[`contacts.0.${k}`]?.[0] ?? (contactWide && k === (/way to reach/i.test(contactWide) ? "phone" : "name") ? contactWide : undefined);

  // A customer with a similar name is shown while typing (nothing is stopped: a new one can still be added).
  const name = q.name.trim();
  useEffect(() => {
    if (name.length < 3) return;
    let live = true;
    const t = setTimeout(async () => {
      const list = await search(name).catch(failedWhenRejected("the customers"));
      const words = name
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 2);
      if (live) setFound(isFailed(list) ? { name, list: [], failed: true } : { name, list: list.filter((c) => words.some((w) => c.name.toLowerCase().includes(w))).slice(0, 2) });
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [name, search]);
  const similar = name.length >= 3 && found.name === name ? found.list : [];
  // The look for a similar name failed: said (saving still checks for the same name).
  const checkFailed = name.length >= 3 && found.name === name && !!found.failed;

  const save = async (allowDuplicate = false) => {
    onBusy(true);
    const r = await add({
      ...q,
      contact: q.contact.trim() || (q.type === "individual" ? q.name : ""),
      whatsapp: sameWhatsapp ? "" : q.whatsapp,
      allowDuplicate,
    });
    onBusy(false);
    if (r.ok) onUse(r.customer, r.contacts);
    else setResult(r);
  };
  const saveNow = useRef(save);
  useEffect(() => {
    saveNow.current = save;
  });
  useEffect(() => {
    onReady({ save: () => void saveNow.current() });
  }, [onReady]);

  const use = async (m: { id: string; label: string }) => {
    const read = await search(m.label).catch(failedWhenRejected("the customers"));
    const found = isFailed(read) ? undefined : read.find((c) => c.id === m.id);
    onUse(found ?? { id: m.id, name: m.label, country: UNKNOWN_COUNTRY, primaryContact: null });
  };
  const matches = result?.matches?.length
    ? result.matches.map((m) => ({ id: m.id, label: m.label, detail: m.detail ?? "" }))
    : similar.map((c) => ({
        id: c.id,
        label: c.name,
        detail: [countryName(c.country), c.primaryContact?.name].filter(Boolean).join(" · "),
      }));

  return (
    <section aria-label="New customer" className="flex flex-col gap-4" onKeyDown={noSubmit}>
      <div className="-mb-1 flex items-center gap-2">
        <h4 className="text-base font-bold">New customer</h4>
      </div>
      {checkFailed && <p className="text-xs text-bad">Could not look for a customer with a similar name. Saving still checks for the same name.</p>}
      {matches.length > 0 && (
        <Notice tone="todo">
          <div className="flex flex-col gap-2">
          {matches.map((m) => (
            <div key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="min-w-0 flex-1">
                Already a customer? <b className="font-semibold">{m.label}</b>
                {m.detail && <span className="text-text-2"> · {m.detail}</span>}
              </span>
              <Button size="sm" onClick={() => void use(m)}>
                Use this one
              </Button>
            </div>
          ))}
          {result?.matches?.length ? (
            <Button size="xs" variant="ghost" className="self-start" onClick={() => void save(true)}>
              It’s a different customer: add it anyway
            </Button>
          ) : null}
          </div>
        </Notice>
      )}
      {result && !result.matches?.length && !Object.keys(result.errors ?? {}).length && (
        <p className="text-sm text-bad">{result.message}</p>
      )}
      <ChoiceChips
        label="Type"
        value={q.type ?? "company"}
        options={PARTY_TYPES}
        labels={PARTY_TYPE_LABEL}
        onChange={(t) => set("type", t)}
      />
      <div className="grid gap-x-4 gap-y-3.5 md:grid-cols-3">
        <Field label="Name" htmlFor="qc-name" required error={err("name")} className="md:col-span-2">
          <Input id="qc-name" value={q.name} onChange={(e) => set("name", e.target.value)} maxLength={200} autoFocus />
        </Field>
        <Field label="Country" htmlFor="qc-country" required error={err("country")}>
          <CountrySelect id="qc-country" value={q.country} onChange={(code) => set("country", code)} />
        </Field>
      </div>
      <p className={cn(capsClass, "-mb-1")}>Main contact</p>
      <div className="grid gap-x-4 gap-y-3.5 md:grid-cols-3">
        <Field label="Name" htmlFor="qc-contact" required={q.type !== "individual"} error={contactErr("name")}>
          <Input id="qc-contact" value={q.contact} onChange={(e) => set("contact", e.target.value)} maxLength={120} />
        </Field>
        <Field label="Position" htmlFor="qc-position" optional error={contactErr("position")}>
          <Input id="qc-position" value={q.position} onChange={(e) => set("position", e.target.value)} maxLength={80} />
        </Field>
        <Field label="Email" htmlFor="qc-email" error={contactErr("email")}>
          <Input id="qc-email" type="email" value={q.email} onChange={(e) => set("email", e.target.value)} />
        </Field>
        <Field label="Phone" htmlFor="qc-phone" error={contactErr("phone")}>
          <Input id="qc-phone" type="tel" value={q.phone} onChange={(e) => set("phone", e.target.value)} />
        </Field>
        <Field label="WhatsApp" htmlFor="qc-whatsapp" error={contactErr("whatsapp")}>
          {sameWhatsapp ? (
            <label className="flex h-10 cursor-pointer items-center gap-2.5 rounded-[10px] border border-line-strong bg-surface px-3 text-sm max-sm:h-11">
              <input
                id="qc-whatsapp"
                type="checkbox"
                role="switch"
                checked
                onChange={() => setSameWhatsapp(false)}
                className="peer sr-only"
              />
              <span
                aria-hidden
                className="relative h-5 w-9 rounded-full bg-primary-solid peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-text after:absolute after:top-0.5 after:right-0.5 after:size-4 after:rounded-full after:bg-white"
              />
              Same as phone
            </label>
          ) : (
            <Input id="qc-whatsapp" type="tel" value={q.whatsapp} onChange={(e) => set("whatsapp", e.target.value)} autoFocus />
          )}
        </Field>
      </div>
      <button
        type="button"
        aria-expanded={more}
        onClick={() => setMore((m) => !m)}
        className={cn(linkClass, "flex items-center gap-1.5 self-start text-sm")}
      >
        <ChevronRight aria-hidden className={cn("size-4 transition-transform", more && "rotate-90")} /> More: address, tax no., currency,
        initials
      </button>
      {more && (
        <div className="grid gap-x-4 gap-y-3.5 md:grid-cols-3">
          <Field label="Address" htmlFor="qc-address" optional error={err("address")} className="md:col-span-3">
            <Input id="qc-address" value={q.address} onChange={(e) => set("address", e.target.value)} maxLength={500} />
          </Field>
          <Field label="Tax no." htmlFor="qc-tax" optional error={err("taxNo")}>
            <Input id="qc-tax" value={q.taxNo} onChange={(e) => set("taxNo", e.target.value)} maxLength={60} />
          </Field>
          <Field label="Currency" htmlFor="qc-currency" error={err("defaultCurrency")}>
            <CurrencySelect id="qc-currency" value={q.defaultCurrency ?? "USD"} onChange={(e) => set("defaultCurrency", e.target.value)} />
          </Field>
          <Field label="Initials on documents" htmlFor="qc-initials" optional error={err("initials")}>
            <Input id="qc-initials" value={q.initials} onChange={(e) => set("initials", e.target.value.toUpperCase())} maxLength={6} />
          </Field>
        </div>
      )}
    </section>
  );
}
