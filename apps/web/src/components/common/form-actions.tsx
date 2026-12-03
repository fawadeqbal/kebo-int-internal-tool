"use client";

import { Button } from "@kebo/ui";
import { SubmitButton } from "@kebo/ui/client";

/** A small form's frame, inside a card or a window. */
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
