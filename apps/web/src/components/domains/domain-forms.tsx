"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Plus, RefreshCw } from "lucide-react";
import { Button, Field, Input } from "@kebo/ui";
import { SubmitButton, toast } from "@kebo/ui/client";
import { ActionForm } from "@/components/common/action-form";
import { ConfirmDialog } from "@/components/common/dialog";
import { PANEL_FORM, PanelBody, PanelKeys, SidePanel, useSidePanel, WhatHappens, WindowFooter } from "@/components/common/panel";
import type { ActionState } from "@/lib/actions";

/*
 * A company's own domain, connected, checked and removed: in Settings › Address by the company itself, and on the
 * platform's company page for a client who asked us. The two say it in their own words; the forms are these.
 */

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** The button in a card's header that opens the window to connect a domain (?panel=<panel>). */
export function ConnectDomain({
  panel: name,
  label,
  title,
  description,
  action,
  inputId,
  nobody,
  lines,
  submit,
}: {
  panel: string;
  label: string;
  title: string;
  description: string;
  action: FormAction;
  inputId: string;
  /** What the domain is called until one is typed ("Your domain"). */
  nobody: string;
  /** What happens, with the domain typed so far. */
  lines: (shown: string) => ReactNode[];
  submit: string;
}) {
  const panel = useSidePanel(name);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => panel.openPanel()}>
        <Plus aria-hidden /> {label}
      </Button>
      {panel.open && (
        <SidePanel title={title} description={description} onClose={() => panel.close()}>
          <PanelBody>
            <DomainForm action={action} inputId={inputId} nobody={nobody} lines={lines} submit={submit} onSaved={() => panel.close()} />
          </PanelBody>
        </SidePanel>
      )}
    </>
  );
}

/** The window's form: the domain typed (lower case, no spaces) and what will happen; it starts empty each time it opens. */
function DomainForm({
  action,
  inputId,
  nobody,
  lines,
  submit,
  onSaved,
}: {
  action: FormAction;
  inputId: string;
  nobody: string;
  lines: (shown: string) => ReactNode[];
  submit: string;
  onSaved: () => void;
}) {
  const [domain, setDomain] = useState("");
  const shown = domain.trim() || nobody;
  return (
    <ActionForm action={action} className={PANEL_FORM} showSuccess={false} onDone={onSaved}>
      {(s) => (
        <>
          <Field label="Domain" htmlFor={inputId} error={s.errors?.domain ?? (s.ok === false && s.message ? [s.message] : undefined)}>
            <Input
              id={inputId}
              name="domain"
              value={domain}
              onChange={(e) => setDomain(e.target.value.toLowerCase().replace(/\s/g, ""))}
              maxLength={253}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
            />
          </Field>
          <WhatHappens lines={lines(shown)} />
          <WindowFooter>
            <SubmitButton pendingText="Checking…">{submit}</SubmitButton>
            <PanelKeys />
          </WindowFooter>
        </>
      )}
    </ActionForm>
  );
}

/** "Check now": the domain's record is looked up again on the spot. */
export function CheckDomain({ action, variant }: { action: FormAction; variant?: "secondary" }) {
  return (
    <ActionForm action={action}>
      <SubmitButton size="sm" variant={variant} pendingText="Checking…">
        <RefreshCw aria-hidden /> Check now
      </SubmitButton>
    </ActionForm>
  );
}

/** "Remove", after a question; what follows is said in the page's own words (`connected`: it was in use). */
export function RemoveDomain({
  label,
  domain,
  connected,
  remove,
  children,
}: {
  label: string;
  domain: string;
  connected: boolean;
  remove: () => Promise<ActionState>;
  /** The question's words: when it was in use, and when it was not yet. */
  children: (connected: boolean) => ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const removeIt = () =>
    start(async () => {
      const r = await remove();
      setAsking(false);
      toast({
        ...(r.ok ? {} : { kind: "fail" as const }),
        message: r.message ?? (r.ok ? "Domain removed." : "Could not remove the domain."),
      });
      if (r.ok) router.refresh();
    });
  return (
    <>
      <Button size="sm" variant="danger-ghost" onClick={() => setAsking(true)}>
        {label}
      </Button>
      {asking && (
        <ConfirmDialog
          title={`Remove ${domain}?`}
          confirmLabel="Remove"
          danger
          busy={pending}
          onCancel={() => setAsking(false)}
          onConfirm={removeIt}
        >
          {children(connected)}
        </ConfirmDialog>
      )}
    </>
  );
}

/** Copies a text (a record's value, a message for the client) and says so for two seconds. */
export function CopyText({
  text,
  label = "Copy",
  done: doneLabel = "Copied",
  name,
}: {
  text: string;
  label?: string;
  done?: string;
  name?: string;
}) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      aria-label={name}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        })
      }
    >
      {done ? <Check aria-hidden /> : <Copy aria-hidden />} {done ? doneLabel : label}
    </Button>
  );
}
