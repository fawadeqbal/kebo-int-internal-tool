"use client";

import { Picker } from "@/components/common/picker";
import { useEffect, useRef, useState } from "react";
import { Factory } from "lucide-react";
import {
} from "@kebo/shared";
import { Input } from "@kebo/ui";
import type { ActionState } from "@/lib/actions";
import type { SupplierOption } from "@/lib/types-deals";
import { TypeToPick } from "@/components/common/type-to-pick";
import { ChoiceChips } from "@/components/common/choice-chips";
import type { Failed } from "@/lib/failed";
import {
} from "@/components/deals/terms-fields";
import { type QuoteState, type AskedSupplier, type OfferStep, FIELD_STEP } from "./offer-form-model";

/** The usual Chinese ports, offered under the Port field (any other can be typed). */
export const PORTS = ["Qingdao", "Shanghai", "Ningbo", "Tianjin", "Shenzhen", "Guangzhou", "Xiamen", "Dalian"];

/**
 * The port (or the supplier's town for EXW) as its own field: type it, or pick one of the usual ports from the
 * list under it — the one list chooser (TypeToPick), as for a country. For EXW the town is typed, no list.
 */
export function PortPicker({ id, value, onChange, exw }: { id: string; value: string; onChange: (v: string) => void; exw: boolean }) {
  return <TypeToPick id={id} free value={value} onChange={onChange} options={exw ? [] : PORTS.map((p) => ({ value: p, label: p }))} listLabel="Ports" />;
}

/**
 * Choose a known supplier, or "+ New supplier" with what was typed: the window's New supplier form (`onNew`), as a
 * new customer is added on an inquiry. The suppliers asked for this inquiry come first (design 18 Nov); typing
 * searches them all. Drawn by the one Picker.
 */
export function SupplierPicker({
  value,
  onChange,
  onNew,
  contact,
  search,
  asked = [],
  error,
}: {
  value: QuoteState["supplier"];
  /** The chosen one's contact person, when it is not among those asked (a supplier just added). */
  contact?: string | null;
  onChange: (f: QuoteState["supplier"], known?: SupplierOption) => void;
  /** "+ New supplier": opens the New supplier form with what was typed (without it: added on save, by name). */
  onNew?: (typed: string) => void;
  search: (q: string) => Promise<SupplierOption[] | Failed>;
  asked?: AskedSupplier[];
  error?: string[];
}) {
  const known = value ? asked.find((a) => a.id === value.id) : undefined;
  return (
    <Picker<AskedSupplier>
      inputId="supplier"
      placeholder="Search suppliers"
      listLabel="Suppliers"
      icon={<Factory />}
      chosen={value && { name: value.name, sub: !value.id ? "New supplier — added when you save" : (known?.note ?? known?.contactPerson ?? contact ?? "") }}
      onClear={() => onChange(null)}
      onPick={(f) => onChange({ id: f.id, name: f.name }, f)}
      search={search}
      first={{ title: "Asked for this inquiry", rows: asked, line: (f) => ({ sub: f.note ?? f.contactPerson }) }}
      othersTitle="Other suppliers"
      line={(f) => ({ sub: f.contactPerson })}
      newLabel="New supplier"
      onNew={onNew ?? ((typed) => onChange({ id: null, name: typed }))}
      newOnlyWhenTyped
      empty={(typed) => (typed ? `No supplier matches “${typed}”` : "No suppliers yet: type the name of the first one.")}
      error={error}
    />
  );
}

/* ---------------------------------------------------------------- the offer's window, in steps (design 18 Nov) */

/** The offer's tax (design 18 Nov): included in their prices, added on top, or none — and its %. */
export function TaxChoice({ id, included, rate, onChange }: { id: string; included: boolean; rate: string; onChange: (included: boolean, rate: string) => void }) {
  const none = Number(rate || 0) === 0;
  const kind = none ? "none" : included ? "included" : "added";
  const [lastRate, setLastRate] = useState(none ? "13" : rate);
  return (
    <span className="flex flex-wrap items-center gap-2.5">
      <ChoiceChips
        id={id}
        label="Tax"
        value={kind}
        options={["included", "added", "none"] as const}
        labels={{ included: "Included", added: "Added", none: "No tax" }}
        onChange={(k) => {
          if (k === "none") {
            if (!none) setLastRate(rate);
            onChange(included, "0");
          } else onChange(k === "included", none ? lastRate || "13" : rate);
        }}
      />
      {!none && (
        <span className="flex items-center gap-1.5">
          <Input
            aria-label="Tax %"
            inputMode="decimal"
            unit="%"
            className="w-24 text-right tabular"
            value={rate}
            onChange={(e) => onChange(included, e.target.value.replace(/[^\d.]/g, ""))}
          />
        </span>
      )}
    </span>
  );
}

/** A save refused for a field on another step opens that step, so the field and its message are in view. */
export function JumpToError({ st, onJump }: { st: ActionState; onJump: (step: OfferStep) => void }) {
  // Once per answer: a later step change by hand is not undone.
  const jump = useRef(onJump);
  useEffect(() => {
    jump.current = onJump;
  });
  useEffect(() => {
    const first = Object.keys(st.errors ?? {}).find((k) => st.errors?.[k]?.length);
    if (first) jump.current(FIELD_STEP[first] ?? "prices");
  }, [st]);
  return null;
}
