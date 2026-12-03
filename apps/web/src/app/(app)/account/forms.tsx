"use client";

import { FormButtons } from "@/components/common/route-window";
import { Check } from "lucide-react";
import { Field, Input } from "@kebo/ui";
import { SubmitButton } from "@kebo/ui/client";
import { ActionForm } from "@/components/common/action-form";
import { EditButton } from "@/components/common/edit-button";
import { PanelBody, SidePanel, useSidePanel } from "@/components/common/panel";
import { PasswordForm } from "@/components/people/password-form";
import type { ActionState } from "@/lib/actions";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** ✎ Change in the Password card's header, and the side panel it opens (?panel=password). */
export function PasswordEdit({ action }: { action: Action }) {
  const panel = useSidePanel("password");
  return (
    <>
      <EditButton label="Change" aria-label="Change my password" onClick={() => panel.openPanel()} />
      {panel.open && (
        <SidePanel title="Change my password" description="Changing it signs you out on your other devices." onClose={() => panel.close()}>
          <PanelBody>
            <PasswordForm action={action} onSaved={() => panel.close()} />
          </PanelBody>
        </SidePanel>
      )}
    </>
  );
}


/**
 * The Profile card (board My account): your name, email (who manages people changes it) and phone. No language
 * choice while the app is in English only (Urdu also needs right-to-left): it comes back with the translations.
 */
export function ProfileForm({
  action,
  name,
  email,
  phone,
}: {
  action: Action;
  name: string;
  email: string;
  phone?: string | null;
}) {
  return (
    <ActionForm action={action} className="grid gap-4 sm:grid-cols-2">
      {(s) => (
        <>
          <Field label="Name" required htmlFor="profile-name" error={s.errors?.name}>
            <Input id="profile-name" name="name" maxLength={120} required autoComplete="name" defaultValue={s.values?.name ?? name} />
          </Field>
          <Field label="Phone" htmlFor="profile-phone" error={s.errors?.phone}>
            <Input id="profile-phone" name="phone" type="tel" maxLength={40} autoComplete="tel" defaultValue={s.values?.phone ?? phone ?? ""} />
          </Field>
          {/* Shown, not typed: not marked required, and the whole width so it is never cut (review 24 Nov, A-44). */}
          <Field label="Email" htmlFor="profile-email" hint="Someone who manages people can change it." className="sm:col-span-2">
            <Input id="profile-email" type="email" value={email} readOnly className="bg-surface-2 text-text-2" />
          </Field>
          <FormButtons reset className="border-t border-line pt-4 sm:col-span-2">
            <SubmitButton pendingText="Saving…">
              <Check aria-hidden />
              Save changes
            </SubmitButton>
          </FormButtons>
        </>
      )}
    </ActionForm>
  );
}

/** The Password card: current, new and the new one again, side by side. */
export function PasswordCardForm({ action }: { action: Action }) {
  return (
    <ActionForm action={action} resetOnSuccess className="grid gap-4 sm:grid-cols-3">
      {(s) => (
        <>
          <Field label="Current password" required htmlFor="current" error={s.errors?.current}>
            <Input
              id="current"
              name="current"
              type="password"
              required
              autoComplete="current-password"
              aria-invalid={!!s.errors?.current}
            />
          </Field>
          <Field label="New password" required htmlFor="next" error={s.errors?.next} hint="At least 10 characters">
            <Input id="next" name="next" type="password" required autoComplete="new-password" aria-invalid={!!s.errors?.next} />
          </Field>
          <Field label="Repeat new password" required htmlFor="confirm" error={s.errors?.confirm}>
            <Input id="confirm" name="confirm" type="password" required autoComplete="new-password" aria-invalid={!!s.errors?.confirm} />
          </Field>
          <FormButtons className="border-t border-line pt-4 sm:col-span-3">
            <SubmitButton pendingText="Changing…">
              <Check aria-hidden />
              Change password
            </SubmitButton>
          </FormButtons>
        </>
      )}
    </ActionForm>
  );
}
