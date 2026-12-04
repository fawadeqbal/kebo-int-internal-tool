"use client";

import { Field, Select } from "@kebo/ui";
import { toast } from "@kebo/ui/client";
import { ActionForm } from "@/components/common/action-form";
import type { ActionState } from "@/lib/actions";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** "Responsible person" (board): a list that saves as soon as another person is chosen. */
export function AssignSelect({
  action,
  people,
  current,
}: {
  action: Action;
  people: { id: string; name: string }[];
  current: string | null;
}) {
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
