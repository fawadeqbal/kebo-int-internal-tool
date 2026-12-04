"use client";

import { useId, useState } from "react";
import { Check, Undo2 } from "lucide-react";
import { Button, Field, Textarea } from "@kebo/ui";
import { SubmitButton } from "@kebo/ui/client";
import { ActionForm } from "@/components/common/action-form";
import { Modal } from "@/components/common/dialog";
import { ConfirmAction } from "@/components/people/confirm-action";
import type { ActionState } from "@/lib/actions";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * An approver's two buttons on money waiting for approval: "Send back…" (asks why, in a dialog) and
 * "Approve" (records it now as the usual payment or expense). `what` names the row for screen readers
 * ("money received · SO-2026-0447 · USD 1,000.00").
 */
export function ApproveButtons({ approve, sendBack, what, verb = "Verify" }: { approve: Action; sendBack: Action; what: string; /** The word on the button ("Verify" where the page says verify). */ verb?: "Approve" | "Verify" }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex flex-wrap items-start justify-end gap-2">
      <Button size="sm" variant="secondary" onClick={() => setAsking(true)} aria-haspopup="dialog" aria-label={`Send back ${what}`}>
        <Undo2 aria-hidden /> Send back…
      </Button>
      <ActionForm action={approve} showSuccess={false}>
        <SubmitButton size="sm" pendingText={verb === "Verify" ? "Verifying…" : "Approving…"} aria-label={`${verb} ${what}`}>
          <Check aria-hidden /> {verb}
        </SubmitButton>
      </ActionForm>
      {asking && <SendBackDialog action={sendBack} what={what} onClose={() => setAsking(false)} />}
    </div>
  );
}

/** The submitter takes back one waiting or sent back. */
export function WithdrawButton({ action }: { action: Action }) {
  return (
    <ConfirmAction
      action={action}
      label="Withdraw"
      confirm="Withdraw it? It will not be recorded, and its photo is deleted."
      pendingText="Withdrawing…"
    />
  );
}

/**
 * "Why is it sent back?" — the reason goes to the person who added it. A window like every other (Modal): Escape, ✕
 * or Back closes it (asking first when a reason was typed), Cancel closes it; focus goes back to the button.
 */
function SendBackDialog({ action, what, onClose }: { action: Action; what: string; onClose: () => void }) {
  const id = useId();
  return (
    <Modal title="Send it back" sub={`${what}. Nothing is recorded; they get your reason and can fix it and send it again.`} onClose={onClose}>
      <ActionForm action={action} onDone={onClose} className="flex flex-col gap-4">
        {(s) => (
          <>
            <Field label="Why?" htmlFor={`${id}-r`} error={s.errors?.reason} hint="Up to 500 characters">
              <Textarea id={`${id}-r`} name="reason" rows={3} maxLength={500} required data-autofocus="" defaultValue={s.values?.reason} />
            </Field>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" data-window-cancel="" onClick={onClose}>
                Cancel
              </Button>
              <SubmitButton pendingText="Sending back…">Send back</SubmitButton>
            </div>
          </>
        )}
      </ActionForm>
    </Modal>
  );
}

/** "Verify chosen": the form the ticked rows belong to (their checkboxes say form="verify-chosen"). */
export function VerifyChosen({ action }: { action: Action }) {
  return (
    <ActionForm action={action} id="verify-chosen" className="flex flex-col items-end gap-1">
      <SubmitButton pendingText="Verifying…">
        <Check aria-hidden /> Verify chosen
      </SubmitButton>
    </ActionForm>
  );
}
