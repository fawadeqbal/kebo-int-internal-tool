"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { Check, RefreshCw } from "lucide-react";
import { orderTabPath, type PaperCheck } from "@kebo/shared";
import { Button, capsClass, cn, controlClass, controlSizes, Field, Input, linkClass, TextButton } from "@kebo/ui";
import {
} from "@/components/window/doc-window";
import { Modal } from "@/components/common/dialog";
import type { HsLine, PaperChecks } from "@/lib/types-papers";
import { useTime } from "@/lib/time-client";

/** One "Filled from the order" line: tick or dot, label, what it takes; missing data typed right there. */
export function CheckRow({
  c,
  fix,
  hsLines,
  canFix,
  base,
  onFix,
  pending,
}: {
  c: PaperCheck;
  fix?: { label: string; type: "text" | "date"; saves: string };
  hsLines: HsLine[];
  canFix: boolean;
  base: string;
  onFix: (field: string, value: string, lineId?: string) => void;
  pending: boolean;
}) {
  const id = useId();
  const [v, setV] = useState("");
  const [hs, setHs] = useState<Record<string, string>>({});
  // Saved on leaving the field as well as with Save (e2e 24 Nov: Tab did not save, and the live paper waited for it);
  // each value once, so the blur that comes before a click on Save does not save it twice.
  const sent = useRef<Record<string, string>>({});
  const save = (key: string, value: string, run: () => void) => {
    if (!value || pending || sent.current[key] === value) return;
    sent.current[key] = value;
    run();
  };
  const mark = c.ok ? (
    <Check className="size-4 shrink-0 text-ok" strokeWidth={3} aria-label="From the order" />
  ) : (
    <span
      role="img"
      className={cn("mx-1 block size-2.5 shrink-0 rounded-full", c.required ? "bg-action" : "bg-warn")}
      aria-label={c.required ? "Needed" : "Missing"}
    />
  );
  const input = canFix && !c.ok && c.fix && c.fix !== "hs" && fix;
  const href = !c.ok && c.href ? (c.href.startsWith("/") ? c.href : `${base}/${orderTabPath(c.href)}`) : null;
  return (
    <li className="flex flex-col gap-1.5 py-2.5">
      <div className="flex items-center gap-2.5 text-sm">
        {mark}
        <span className={cn("shrink-0", !c.ok && c.required && "font-medium")}>{c.label}</span>
        {input ? (
          <form
            className="ml-auto flex min-w-0 items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              save("", v.trim(), () => onFix(c.fix!, v.trim()));
            }}
          >
            <label htmlFor={id} className="sr-only">
              {fix.label}
            </label>
            <input
              id={id}
              type={fix.type}
              value={v}
              onChange={(e) => setV(e.target.value)}
              onBlur={() => save("", v.trim(), () => onFix(c.fix!, v.trim()))}
              className={cn(controlClass, controlSizes.sm, "w-36 min-w-0 border-primary/60")}
            />
            {v.trim() && (
              <Button type="submit" size="xs" variant="secondary" disabled={pending}>
                {pending ? "…" : "Save"}
              </Button>
            )}
          </form>
        ) : (
          <span className="ml-auto min-w-0 truncate text-right text-xs text-text-2" title={c.value}>
            {href ? (
              <Link href={href} className={linkClass}>
                {c.value} · add it
              </Link>
            ) : (
              c.value
            )}
          </span>
        )}
      </div>
      {c.warn && (
        <p className="pl-6 text-xs text-bad">
          <span className="font-medium">{c.value}</span> · {c.warn}
        </p>
      )}
      {input && <p className="pl-6 text-xs text-muted">{c.warn ? "A new date typed here" : "Adding it here"} also saves it on {fix.saves}.</p>}
      {canFix && !c.ok && c.fix === "hs" && hsLines.length > 0 && (
        <ul className="flex flex-col gap-1.5 pl-6">
          {hsLines.map((l) => (
            <li key={l.id}>
              <form
                className="flex items-center gap-2 text-xs"
                onSubmit={(e) => {
                  e.preventDefault();
                  save(l.id, hs[l.id]?.trim() ?? "", () => onFix("hs", hs[l.id]!.trim(), l.id));
                }}
              >
                <label htmlFor={`${id}-${l.id}`} className="min-w-0 flex-1 truncate text-text-2">
                  {l.description}
                </label>
                <input
                  id={`${id}-${l.id}`}
                  value={hs[l.id] ?? ""}
                  onChange={(e) => setHs((x) => ({ ...x, [l.id]: e.target.value }))}
                  onBlur={() => save(l.id, hs[l.id]?.trim() ?? "", () => onFix("hs", hs[l.id]!.trim(), l.id))}
                  inputMode="decimal"
                  className={cn(controlClass, controlSizes.sm, "w-28 tabular")}
                />
                {hs[l.id]?.trim() && (
                  <Button type="submit" size="xs" variant="secondary" disabled={pending}>
                    Save
                  </Button>
                )}
              </form>
              {/* The code the same item had on an earlier order: taken with one click, never filled in by itself. */}
              {l.suggest && !hs[l.id]?.trim() && (
                <TextButton
                  type="button"
                  className="mt-1 text-xs"
                  disabled={pending}
                  onClick={() => save(l.id, l.suggest!.hsCode, () => onFix("hs", l.suggest!.hsCode, l.id))}
                >
                  Use {l.suggest.hsCode}, as on {l.suggest.from}
                </TextButton>
              )}
            </li>
          ))}
          <li className="text-xs text-muted">Saved on the order&apos;s item, so every document has it.</li>
        </ul>
      )}
    </li>
  );
}

/**
 * "Refresh from customer": asks why (kept in the order's history) before the buyer is taken again. A window like
 * every other (Modal): Escape, ✕, Back or a click beside it closes it (asking first when a reason was typed);
 * the reason starts empty each time it opens.
 */
export function RefreshBuyer({
  open,
  onClose,
  onSave,
  pending,
  changes,
}: {
  open: boolean;
  onClose: () => void;
  onSave: (reason: string) => void;
  pending: boolean;
  changes: string[];
}) {
  return open ? <RefreshBuyerWindow onClose={onClose} onSave={onSave} pending={pending} changes={changes} /> : null;
}

function RefreshBuyerWindow({
  onClose,
  onSave,
  pending,
  changes,
}: {
  onClose: () => void;
  onSave: (reason: string) => void;
  pending: boolean;
  changes: string[];
}) {
  const [reason, setReason] = useState("");
  const id = useId();
  return (
    <Modal
      title="Refresh the buyer from the customer?"
      onClose={onClose}
      busy={pending}
      footer={
        <Button type="submit" form={`${id}-form`} variant="primary" disabled={pending || !reason.trim()}>
          {pending ? "Saving…" : "Refresh the buyer"}
        </Button>
      }
    >
      <form
        id={`${id}-form`}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason.trim()) onSave(reason.trim());
        }}
      >
        <p className="text-sm text-text-2">
          {changes.length ? `The customer's ${changes.join(", ")} changed since the order was made. ` : ""}
          Documents made from now on print the customer as it is now. Documents already made final keep the buyer they were printed with.
        </p>
        <Field label="Why?" htmlFor={`${id}-reason`} hint="Kept in the order's history.">
          <Input
            id={`${id}-reason`}
            value={reason}
            maxLength={300}
            data-autofocus=""
            aria-describedby={`${id}-reason-hint`}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </form>
    </Modal>
  );
}

/** The buyer the paper prints: as on the order (frozen when it was made), with "Refresh from customer". */
export function BuyerBox({
  p,
  editing,
  pending,
  onRefresh,
}: {
  p: PaperChecks;
  editing: boolean;
  pending: boolean;
  onRefresh: (reason: string) => Promise<boolean>;
}) {
  const { date } = useTime();
  const [open, setOpen] = useState(false);
  if (!p.buyer) return null;
  const { buyer: b, changes } = p.buyer;
  const numbers = [b.taxNo ? `Tax no. ${b.taxNo}` : null, b.regNo ? `Reg. no. ${b.regNo}` : null].filter(Boolean).join(" · ");
  return (
    <section aria-labelledby="buyer" className="rounded-lg border border-line p-3">
      <div className="flex items-center justify-between gap-3">
        <h3 id="buyer" className={capsClass}>
          Buyer as on the order
        </h3>
        {editing && p.canRefreshBuyer && (
          <Button size="xs" variant="ghost" className="-my-1 shrink-0" onClick={() => setOpen(true)}>
            <RefreshCw aria-hidden /> Refresh from customer
          </Button>
        )}
      </div>
      <p className="mt-1 text-sm font-medium">{b.name}</p>
      {(b.address || b.country) && (
        <p className="text-xs whitespace-pre-line text-text-2">{[b.address, b.country].filter(Boolean).join(", ")}</p>
      )}
      {numbers && <p className="text-xs text-muted">{numbers}</p>}
      {changes.length > 0 ? (
        <p className="mt-2 text-xs text-action">
          The customer&apos;s {changes.join(", ")} changed since. This document prints the buyer as on the order until it is refreshed.
        </p>
      ) : (
        <p className="mt-2 text-xs text-muted">
          {b.from === "customer" ? "Refreshed from the customer" : "Taken when the order was made"}
          {b.takenOn ? ` · ${date(b.takenOn)}` : ""} · the same as the customer now.
        </p>
      )}
      <RefreshBuyer
        open={open}
        onClose={() => setOpen(false)}
        pending={pending}
        changes={changes}
        onSave={async (reason) => {
          if (await onRefresh(reason)) setOpen(false);
        }}
      />
    </section>
  );
}

/** The quotation's payment text against the route, when they differ: print it too, or not (the default). */
export function TermsBox({ p }: { p: PaperChecks }) {
  const t = p.terms;
  if (!t) return null;
  return (
    <section aria-labelledby="terms" className="rounded-lg border border-warn/40 bg-warn-soft p-3">
      <h3 id="terms" className={capsClass}>
        Payment terms
      </h3>
      <p className="mt-1 text-sm">
        The quotation said <q className="font-medium">{t.quoted.split(/\r?\n/)[0]!.replace(/[\s.;,]+$/, "")}</q>; the route is now{" "}
        <strong>{t.route}</strong>.
      </p>
      <p className="mt-0.5 text-xs text-text-2">
        The document words the payment terms from the route; the agreed conditions are {t.printed ? "printed too" : "left off"}.{" "}
        {/* One place for how the order's papers print (design "terms that travel"). */}
        <Link href={`/orders/${p.orderId}/documents`} className={linkClass}>
          Change in How the documents print
        </Link>
      </p>
    </section>
  );
}


/* ---------------------------------------------------------------- the order's window */
