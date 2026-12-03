"use client";

import { useEffect, useState } from "react";

import { Clock } from "lucide-react";
import { LOST_REASON_LABEL, LOST_REASONS, MANUAL_MOVES, REASON_CHOICES, type InquiryStage } from "@kebo/shared";
import { Field, Select, Textarea, RULES } from "@kebo/ui";
import { SubmitButton, toast } from "@kebo/ui/client";
import { ActionForm } from "@/components/common/action-form";
import { ReasonChips } from "@/components/edits/reason-chips";
import { PanelButton } from "@/features/orders/components/step-view";
import { PANEL_FORM, PanelBody, SidePanel, useClosePanel, useSidePanel, WindowFooter } from "@/components/common/panel";
import type { ActionState } from "@/lib/actions";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** A panel form's Save / Cancel. */
function Buttons({ save, danger }: { save: string; danger?: boolean }) {
  return (
    <WindowFooter>
      <SubmitButton size="sm" variant={danger ? "danger" : "primary"} pendingText="Saving…">
        {save}
      </SubmitButton>
    </WindowFooter>
  );
}

/** Mark lost (with a reason), start working, or reopen: the moves people make by hand. Everything else moves by itself. */
function StageForm({ to, action, reopen }: { to: InquiryStage; action: Action; reopen?: boolean }) {
  const close = useClosePanel();
  const lost = to === "lost";
  const [why, setWhy] = useState("");
  return (
    <PanelBody>
      <ActionForm action={action} onDone={close} className={PANEL_FORM}>
        {(s) => (
          <>
            <input type="hidden" name="to" value={to} />
            {lost && (
              <fieldset className="flex flex-col gap-2.5">
                <legend className="mb-2 text-md font-semibold">
                  Why was it lost? <span className="text-bad">*</span>
                </legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {LOST_REASONS.map((r) => (
                    <label
                      key={r}
                      className="flex cursor-pointer items-center gap-2.5 rounded-[10px] border border-line px-3 py-2.5 text-sm has-[:checked]:border-primary-solid has-[:checked]:bg-primary-soft/50"
                    >
                      <input type="radio" name="lostReason" value={r} defaultChecked={s.values?.lostReason === r} required className="accent-primary-solid" />
                      {LOST_REASON_LABEL[r]}
                    </label>
                  ))}
                </div>
                {s.errors?.lostReason && <p className="text-xs text-bad">{s.errors.lostReason[0]}</p>}
              </fieldset>
            )}
            {reopen ? (
              // The same "Why?" as putting many on hold: quick reasons, or one's own words (review 24 Nov, S-24).
              <>
                <ReasonChips title="Why reopen it?" choices={REASON_CHOICES.reopen} value={why} onChange={setWhy} />
                <input type="hidden" name="note" value={why} />
              </>
            ) : (
              <Field label="Note" htmlFor="note">
                <Textarea id="note" name="note" rows={3} className="min-h-0" defaultValue={s.values?.note} />
              </Field>
            )}
            {lost && <p className="rounded-xl bg-surface-2 px-3.5 py-3 text-md text-text-2">A quotation sent and not answered is marked “rejected”. You can reopen the inquiry later.</p>}
            <Buttons save={lost ? "Mark lost" : "Confirm"} danger={lost} />
          </>
        )}
      </ActionForm>
    </PanelBody>
  );
}

function HoldForm({ onHold, action }: { onHold: boolean; action: Action }) {
  const close = useClosePanel();
  const [why, setWhy] = useState("");
  return (
    <PanelBody>
      <ActionForm action={action} onDone={close} className={PANEL_FORM}>
        <input type="hidden" name="onHold" value={onHold ? "false" : "true"} />
        {onHold ? (
          <Field label="Note" optional htmlFor="hold-note">
            <Textarea id="hold-note" name="note" rows={3} className="min-h-0" />
          </Field>
        ) : (
          // The same "Why?" as putting many on hold from the list (review 24 Nov, S-24: three layouts).
          <>
            <ReasonChips title="What are we waiting for?" choices={REASON_CHOICES.hold} value={why} onChange={setWhy} />
            <input type="hidden" name="note" value={why} />
          </>
        )}
        <Buttons save={onHold ? "Resume" : "Put on hold"} />
      </ActionForm>
    </PanelBody>
  );
}

/**
 * The decisions in the header's ⋯ (design 17 Nov: put on hold / resume, mark lost, start, reopen): each opens
 * its window from the address (?panel=hold-inquiry, ?panel=move-inquiry&id=lost), on any tab. Closing takes the
 * window out of the address for good (not Back), so an Undo after it cannot bring the window back.
 */
export function DecisionWindows({
  refNo,
  stage,
  onHold,
  canHold,
  canReopen,
  stageAction,
  holdAction,
}: {
  refNo: string;
  stage: InquiryStage;
  onHold: boolean;
  canHold: boolean;
  canReopen: boolean;
  stageAction: Action;
  holdAction: Action;
}) {
  const hold = useSidePanel("hold-inquiry");
  const move = useSidePanel("move-inquiry");
  const m = MANUAL_MOVES[stage].filter((x) => !x.reopen || canReopen).find((x) => x.to === move.id);
  // A move saved changes the stage, and the window goes with it before its form can close it: the address
  // lets go of it too, so an Undo (the stage as it was) does not open it again.
  const gone = move.open && !m;
  const { close: moveClose } = move;
  useEffect(() => {
    if (gone) moveClose({});
  }, [gone, moveClose]);
  return (
    <>
      {hold.open && canHold && (
        <SidePanel
          title={onHold ? "Resume the inquiry" : "Put the inquiry on hold"}
          description={onHold ? "It goes back to the lists as active." : "It stays where it is, marked on hold, until resumed."}
          onClose={() => hold.close({})}
          className={RULES.window.part}
        >
          <HoldForm onHold={onHold} action={holdAction} />
        </SidePanel>
      )}
      {move.open && m && (
        <SidePanel
          title={m.to === "lost" ? `Mark ${refNo} as lost` : m.label}
          description={m.to === "lost" ? "The reason shows on reports. A manager can reopen it." : undefined}
          onClose={() => move.close({})}
          className={RULES.window.part}
        >
          <StageForm to={m.to} action={stageAction} reopen={!!m.reopen} />
        </SidePanel>
      )}
    </>
  );
}

/** Resume or reopen, on the on-hold and lost notes of the Overview. */
export function DecisionButtons({
  stage,
  onHold,
  canHold,
  canReopen,
  stageAction,
  holdAction,
  refNo,
  only,
}: {
  refNo?: string;
  /** Just the hold button (the on-hold banner). */
  only?: "hold";
  stage: InquiryStage;
  onHold: boolean;
  canHold: boolean;
  canReopen: boolean;
  stageAction: Action;
  holdAction: Action;
}) {
  const moves = only ? [] : MANUAL_MOVES[stage].filter((m) => !m.reopen || canReopen);
  if (!moves.length && !canHold) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {canHold && (
        <PanelButton
          variant="secondary"
          size="sm"
          icon={<Clock aria-hidden />}
          label={onHold ? "Take off hold" : "Put on hold"}
          title={onHold ? "Resume the inquiry" : "Put the inquiry on hold"}
          description={onHold ? "It goes back to the lists as active." : "It stays where it is, marked on hold, until resumed."}
          body={<HoldForm onHold={onHold} action={holdAction} />}
        />
      )}
      {moves.map((m) => (
        <PanelButton
          key={m.to}
          variant="secondary"
          size="sm"
          className={m.to === "lost" ? "border-bad/40 text-bad hover:bg-bad-soft" : undefined}
          label={m.to === "lost" ? "Mark lost…" : m.label}
          title={m.to === "lost" ? `Mark ${refNo ?? "the inquiry"} as lost` : m.label}
          description={m.to === "lost" ? "The reason shows on reports. A manager can reopen it." : undefined}
          body={<StageForm to={m.to} action={stageAction} />}
        />
      ))}
    </div>
  );
}

/** Handled by: choose who (managers), or take it yourself. */
export function AssignForm({
  action,
  people,
  current,
  canAssignOthers,
  meId,
}: {
  action: Action;
  people: { id: string; name: string }[];
  current: string | null;
  canAssignOthers: boolean;
  meId: string;
}) {
  const close = useClosePanel();
  return (
    <PanelBody>
      <ActionForm action={action} onDone={close} className={PANEL_FORM}>
        {(s) =>
          canAssignOthers ? (
            <>
              <Field label="Responsible person" htmlFor="assigneeId">
                <Select id="assigneeId" name="assigneeId" defaultValue={s.values?.assigneeId ?? current ?? ""}>
                  <option value="">Nobody</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Buttons save="Save" />
            </>
          ) : (
            <>
              <input type="hidden" name="assigneeId" value={meId} />
              <p className="text-sm text-text-2">You will handle this inquiry.</p>
              <Buttons save="Take it" />
            </>
          )
        }
      </ActionForm>
    </PanelBody>
  );
}

/** "Responsible person" (board): a list that saves as soon as another person is chosen. */
export function AssignSelect({ action, people, current }: { action: Action; people: { id: string; name: string }[]; current: string | null }) {
  return (
    // Saved as soon as it is chosen: the note says who handles it now.
    <ActionForm action={action} showSuccess={false} onDone={(s) => s.message && toast({ message: s.message })}>
      {/* While it asks why, the form is drawn again: from the person chosen, not the one saved (review 24 Nov:
          the choice jumped back and the save after the reason kept the old person). */}
      {(s) => (
        <Field label="Responsible person" htmlFor="handles-it">
          <Select
            id="handles-it"
            name="assigneeId"
            defaultValue={s.values?.assigneeId ?? current ?? ""}
            onChange={(e) => e.currentTarget.form?.requestSubmit()}
          >
            <option value="">Nobody yet</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </ActionForm>
  );
}

export function NoteForm({ action }: { action: Action }) {
  return (
    <ActionForm action={action} resetOnSuccess showSuccess={false} className="flex flex-col gap-2">
      {(s) => (
        <>
          <label htmlFor="inquiry-note" className="text-md font-medium text-text-2">
            Add a note
          </label>
          <Textarea id="inquiry-note" name="body" rows={2} placeholder="Write a note or @mention someone" className="min-h-0" />
          {s.errors?.body && <p className="text-xs text-bad">{s.errors.body[0]}</p>}
          <div>
            <SubmitButton size="sm" variant="secondary" pendingText="Adding…">
              Add note
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
