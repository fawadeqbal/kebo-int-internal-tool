"use client";

import { ChoiceChips } from "@/components/common/choice-chips";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  CLAIM_STATUS_LABEL,
  CLAIM_BEARER_LABEL,
  CLAIM_BEARERS,
  CLAIM_STATUSES,
  SAT_RESULT_LABEL,
  SAT_RESULTS,
  type SatResult,
} from "@kebo/shared";
import { Button, cn, Field, Input, Select, Textarea } from "@kebo/ui";
import { SubmitButton } from "@kebo/ui/client";
import { ConfirmSubmit } from "@/components/common/dialog";
import { ActionForm } from "@/components/common/action-form";
import type { ActionState } from "@/lib/actions";
import type { ClaimView, SatCheckView } from "@/lib/types-flow";
import { Actions, framed } from "@/components/money/payment-route-forms";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

let seq = 0;
const nextKey = () => `n${++seq}`;

/* ---------------------------------------------------------------- shipments */

/** Remove with a confirmation. */
export function RemoveButton({ action, what }: { action: Action; what: string }) {
  return (
    <ActionForm action={action} showSuccess={false} className="inline-flex">
      <ConfirmSubmit confirmLabel="Remove" size="xs" variant="danger-ghost" pendingText="Removing…" message={`Remove ${what}?`}>
        <Trash2 aria-hidden /> Remove
      </ConfirmSubmit>
    </ActionForm>
  );
}

/* ---------------------------------------------------------------- the document set */

/* ---------------------------------------------------------------- delivery and SAT */

interface CheckRow {
  key: string;
  id: string | null;
  item: string;
  result: SatResult;
  note: string;
}

const RESULT_STYLE: Record<SatResult, string> = {
  pending: "border-line bg-surface text-text-2",
  pass: "border-ok bg-ok-soft text-ok",
  fail: "border-bad bg-bad-soft text-bad",
  not_applicable: "border-line bg-surface-3 text-text-2",
};

/** The SAT points: each point with Pass / Fail / N/A buttons and a note; saved together. */
export function SatEditor({ action, checks, suggested, locked }: { action: Action; checks: SatCheckView[]; suggested: string[]; locked: boolean }) {
  const [rows, setRows] = useState<CheckRow[]>(() =>
    checks.length ? checks.map((c) => ({ key: c.id, id: c.id, item: c.item, result: c.result, note: c.note ?? "" })) : suggested.map((t) => ({ key: nextKey(), id: null, item: t, result: "pending" as SatResult, note: "" })),
  );
  const [dirty, setDirty] = useState(!checks.length && suggested.length > 0);
  const set = (i: number, patch: Partial<CheckRow>) => {
    setDirty(true);
    setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  };
  const payload = JSON.stringify({ checks: rows.filter((r) => r.item.trim()).map((r) => ({ id: r.id, item: r.item, result: r.result, note: r.note || null })) });
  if (locked)
    return (
      <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5">
            <span className="min-w-0">
              <span className="block text-sm">{r.item}</span>
              {r.note && <span className="block text-xs text-muted">{r.note}</span>}
            </span>
            <span className={cn("rounded-md border px-2 py-0.5 text-xs font-medium", RESULT_STYLE[r.result])}>{SAT_RESULT_LABEL[r.result]}</span>
          </li>
        ))}
      </ul>
    );
  return (
    <ActionForm action={action} keepFields onDone={() => setDirty(false)} className="flex flex-col gap-2">
      <input type="hidden" name="payload" value={payload} />
      {!checks.length && suggested.length > 0 && <p className="text-xs text-muted">A usual SAT list to start from. Change the points to match the customer&apos;s URS, then save.</p>}
      <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
        {rows.map((r, i) => (
          <li key={r.key} className="grid gap-2 px-3 py-2.5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
            <div className="flex min-w-0 flex-col gap-1">
              <Input size="sm" aria-label={`Point ${i + 1}`} value={r.item} disabled={locked} maxLength={200} onChange={(e) => set(i, { item: e.target.value })} />
              <Input size="sm" aria-label={`Note on point ${i + 1}`} value={r.note} disabled={locked} maxLength={500} onChange={(e) => set(i, { note: e.target.value })} placeholder="Note" className="text-xs" />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <ChoiceChips label={`Result of point ${i + 1}`} value={r.result} options={SAT_RESULTS} labels={SAT_RESULT_LABEL} tones={{ pass: "ok", fail: "bad" }} disabled={locked} onChange={(x) => set(i, { result: x })} />
              {!locked && (
                <Button type="button" size="icon-xs" variant="danger-ghost" aria-label={`Remove point ${i + 1}`} onClick={() => (setDirty(true), setRows((x) => x.filter((_, j) => j !== i)))}>
                  <Trash2 aria-hidden />
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!locked && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => (setDirty(true), setRows((r) => [...r, { key: nextKey(), id: null, item: "", result: "pending", note: "" }]))}>
            <Plus aria-hidden /> Add a point
          </Button>
          <SubmitButton size="sm" pendingText="Saving…" disabled={!dirty}>
            Save the points
          </SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}

/* ---------------------------------------------------------------- claims */

export function ClaimForm({ action, today, onDone }: { action: Action; today: string; onDone: () => void }) {
  return (
    <ActionForm action={action} onDone={onDone} className={framed}>
      {(s) => (
        <>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <Field label="What is wrong" htmlFor="cl-title" error={s.errors?.title}>
              <Input id="cl-title" name="title" maxLength={160} defaultValue={s.values?.title ?? ""} />
            </Field>
            <Field label="Reported on" htmlFor="cl-on" error={s.errors?.openedOn}>
              <Input id="cl-on" name="openedOn" type="date" max={today} defaultValue={s.values?.openedOn ?? today} />
            </Field>
          </div>
          <Field label="Details" htmlFor="cl-detail" optional error={s.errors?.detail}>
            <Textarea id="cl-detail" name="detail" rows={2} className="min-h-0" defaultValue={s.values?.detail ?? ""} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Amount" htmlFor="cl-amount" optional error={s.errors?.amount}>
              <Input id="cl-amount" name="amount" inputMode="decimal" defaultValue={s.values?.amount ?? ""} />
            </Field>
            <Field label="Who pays" htmlFor="cl-bearer" optional error={s.errors?.bearer}>
              <Select id="cl-bearer" name="bearer" defaultValue={s.values?.bearer ?? ""}>
                <option value="">Not decided</option>
                {CLAIM_BEARERS.map((b) => (
                  <option key={b} value={b}>
                    {CLAIM_BEARER_LABEL[b]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Actions save="Open the claim" pending="Saving…" onCancel={onDone} />
        </>
      )}
    </ActionForm>
  );
}

export function ClaimUpdateForm({ action, claim, onDone }: { action: Action; claim: ClaimView; onDone: () => void }) {
  const [status, setStatus] = useState(claim.status);
  const closing = status === "resolved" || status === "rejected";
  return (
    <ActionForm action={action} onDone={onDone} className={cn(framed, "mt-2")}>
      {(s) => (
        <>
          <Field label="Status" htmlFor={`cs-${claim.id}`} error={s.errors?.status}>
            <Select id={`cs-${claim.id}`} name="status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="sm:w-56">
              {CLAIM_STATUSES.map((x) => (
                <option key={x} value={x}>
                  {CLAIM_STATUS_LABEL[x]}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Amount" htmlFor={`ca-${claim.id}`} optional error={s.errors?.amount}>
              <Input id={`ca-${claim.id}`} name="amount" inputMode="decimal" defaultValue={s.values?.amount ?? claim.amount ?? ""} />
            </Field>
            <Field label="Who pays" htmlFor={`cb-${claim.id}`} optional error={s.errors?.bearer}>
              <Select id={`cb-${claim.id}`} name="bearer" defaultValue={s.values?.bearer ?? claim.bearer ?? ""}>
                <option value="">Not decided</option>
                {CLAIM_BEARERS.map((b) => (
                  <option key={b} value={b}>
                    {CLAIM_BEARER_LABEL[b]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {closing && (
            <Field label="How it was settled" htmlFor={`cr-${claim.id}`} error={s.errors?.resolution}>
              <Textarea id={`cr-${claim.id}`} name="resolution" rows={2} className="min-h-0" defaultValue={s.values?.resolution ?? claim.resolution ?? ""} />
            </Field>
          )}
          <Actions save="Save" pending="Saving…" onCancel={onDone} />
        </>
      )}
    </ActionForm>
  );
}

