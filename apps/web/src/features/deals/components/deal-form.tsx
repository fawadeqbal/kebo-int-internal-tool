"use client";

import Link from "next/link";
import { Download, Eye, Sparkles, Trash2 } from "lucide-react";
import {
  ATTACHMENT_KIND_LABEL,
  CHANNEL_LABEL,
  INQUIRY_CHANNELS,
  PRIORITIES,
  PRIORITY_LABEL,
  type AttachmentKind,
} from "@kebo/shared";
import { Button, buttonClass, cn, Field, Input, Select, Textarea, Notice, Badge, EmptyLine } from "@kebo/ui";
import { toast } from "@kebo/ui/client";
import { ConfirmDialog } from "@/components/common/dialog";
import { changeCount, Now, Was } from "@/components/common/change-words";
import { PANEL_FORM, PanelBody, PanelSection, WhatHappens } from "@/components/common/panel";
import { ActionForm } from "@/components/common/action-form";
import { JumpToStep, StepsFooter, StepsFrame } from "@/components/common/steps-frame";
import { CustomerPicker } from "./customer-picker";
import { ChoiceChips } from "@/components/common/choice-chips";
import { FileRow, FileZone, fileSize } from "@/components/common/file-zone";
import { LineTable } from "@/components/lines/line-table";
import { ITEM_COLUMNS } from "./items-sheet";
import { rowKey } from "./form-bits";
import { OTHER, type RequestStep, itemsCount, STEP_ICON, CHANGE_ROW, PART_OF, DETAIL_FIELDS } from "./request-model";
import { NEW_KINDS, KIND_WORD, KindSelect, blobOf, open, ReviewBoxes } from "./deal-form-pieces";
import { NewCustomerForm } from "./new-customer-form";
import { useDealForm } from "./use-deal-form";
export { ReviewBox, Facts } from "./deal-form-pieces";
export { type RequestFile, type RequestStep, itemsCount, numbered } from "./request-model";

/**
 * The inquiry's window, the same for "New inquiry" and "Edit the request", in steps (design 17 Nov):
 * Customer · Items · Details · Files. The items are typed in a sheet (paste a list, Excel) and saved with
 * the rest in one save; changing a saved list asks why first. Files go up once the inquiry is saved.
 */
export function DealForm(props: Parameters<typeof useDealForm>[0]) {
  const t = useDealForm(props);
  const { categories, people, meId, canAssignOthers, canAddCustomer, customerLocked, searchCustomers, recentCustomers, addCustomer, files, itemsUpload, only, onAllSteps, lastChanged, router, viewer, v, contacts, contactsFailed, otherCategory, setOtherCategory, adding, setAdding, addingBusy, setAddingBusy, newCustomer, staged, setStaged, uploading, kindNext, setKindNext, created, asking, setAsking, removing, startRemove, set, step, seen, setStep, sheet, why, create, STEPS, at, last, go, chooseCustomer, submit, contactLine, mainContact, suggestedTitle, assignable, required, body, itemErrors, fieldChanges, itemChanges, counts, total, saveLabel, changesIn, missingIn, needWhy, canSave, setAskWhy, formId, undo, changedNote, changedField, whySheet } = t;
  if (created)
    return (
      <PanelBody>
        <Notice tone="todo">
          <p className="font-medium">The inquiry was saved, but some files did not upload:</p>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {created.failed.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <Link href={`/inquiries/${created.id}/files`} className={buttonClass("primary", "sm", "mt-3")}>
            Open the inquiry’s files and try them again
          </Link>
        </Notice>
      </PanelBody>
    );

  return (
    <PanelBody fill>
      <ActionForm
        id={formId}
        action={submit}
        keepFields
        showSuccess={false}
        className={cn(PANEL_FORM, "min-h-0 gap-0")}
        beforeSend={() => {
          // Saved from Review (new) or Changes (all parts) only: Enter (or Ctrl+Enter) on a step goes on to the next one.
          if (!only && step !== (create ? "review" : "changes")) {
            go(at + 1);
            return false;
          }
          // Nothing changed: nothing to save; something changed: why, first — asked here, once (a sheet).
          if (needWhy && !why?.trim()) {
            setAskWhy(true);
            return false;
          }
          setAskWhy(false);
          return canSave;
        }}
        // What to fix is said as every form says it: "2 things to fix", each a way to its field, on its step
        // (review 24 Nov, X-16: three ways of saying a form could not save).
        reveal={(f) => setStep(f === "items" || f.startsWith("items.") ? "items" : DETAIL_FIELDS.has(f) ? "details" : "customer")}
      >
        {(s) => (
          <>
            <input type="hidden" name="payload" value={JSON.stringify(body)} />
            {needWhy && why?.trim() && <input type="hidden" name="reason" value={why.trim()} />}
            <StepsFrame
              steps={STEPS.map((x, k) => ({
                key: x.key,
                label: x.label,
                summary:
                  x.key === "customer"
                    ? [v.customer?.name, CHANNEL_LABEL[v.channel]].filter(Boolean).join(" · ") || undefined
                    : x.key === "items"
                      ? sheet.rows.length
                        ? itemsCount(sheet.rows)
                        : "none yet"
                      : x.key === "details"
                        ? [v.category, PRIORITY_LABEL[v.priority as keyof typeof PRIORITY_LABEL]].filter(Boolean).join(" · ") || undefined
                        : x.key === "review" || x.key === "changes"
                          ? x.key === "changes" && total
                            ? changeCount(counts)
                            : undefined
                          : files.length + staged.length
                            ? `${files.length + staged.length} file${files.length + staged.length === 1 ? "" : "s"}`
                            : undefined,
                // Ticked only when what it needs is there (review 24 Nov, S-08: steps ticked with the customer missing).
                done: create && k < at && seen.has(x.key) && !missingIn(x.key),
                icon: STEP_ICON[x.key],
                count: create ? undefined : changesIn(x.key) || undefined,
                apart: x.key === "review" || x.key === "changes",
              }))}
              at={step}
              onGo={setStep}
              single={only}
              fill={step === "items"}
              footer={
                step === "customer" && adding !== null ? (
                  <StepsFooter
                    cancel={false}
                    onBack={() => setAdding(null)}
                    backLabel="Back to search"
                    save={{ label: addingBusy ? "Adding…" : "Add and use", busy: addingBusy, onClick: () => newCustomer.current?.save() }}
                  />
                ) : !create ? (
                  <>
                    {whySheet}
                    <StepsFooter
                      onBack={!only && at > 0 ? () => go(at - 1) : null}
                      start={lastChanged ? `Last changed ${lastChanged}` : undefined}
                      jump={at < STEPS.length - 2 ? { label: `Changes${total ? ` · ${total}` : ""}`, onClick: () => setStep("changes") } : null}
                      onNext={only || step === "changes" ? null : () => go(at + 1)}
                      save={{ label: saveLabel, disabled: !canSave, pendingText: uploading ? "Uploading files…" : "Saving…" }}
                    />
                  </>
                ) : (
                  // One strong button (design rules 18 Nov): Next is soft, Back and Review are words.
                  <StepsFooter
                    onBack={at > 0 ? () => go(at - 1) : null}
                    jump={at < STEPS.length - 2 ? { label: "Review", onClick: () => setStep("review") } : null}
                    onNext={step === "review" || last ? null : () => go(at + 1)}
                    nextLabel={at === STEPS.length - 2 ? "Review" : undefined}
                    save={{ label: "Add the inquiry", pendingText: uploading ? "Uploading files…" : "Saving…" }}
                  />
                )
              }
            >
              {/* A refused field on another part: every step, at that one. */}
              <JumpToStep
                errors={s.errors}
                stepOf={(f): RequestStep => (f === "items" || f.startsWith("items.") ? "items" : DETAIL_FIELDS.has(f) ? "details" : "customer")}
                onJump={(k) => {
                  setStep(k);
                  if (only && k !== step) onAllSteps?.();
                }}
              />
              {step === "customer" &&
                (adding !== null && addCustomer ? (
                  <NewCustomerForm
                    initialName={adding}
                    add={addCustomer}
                    search={searchCustomers}
                    onReady={(api) => {
                      newCustomer.current = api;
                    }}
                    onBusy={setAddingBusy}
                    onUse={(c, list) => {
                      setAdding(null);
                      void chooseCustomer(c, list);
                    }}
                  />
                ) : (
                  <PanelSection quiet title="Who asked" first className="md:grid-cols-2 md:gap-x-5 md:gap-y-4">
                    <Field
                      label="Customer"
                      htmlFor="customer"
                      required
                      error={s.errors?.customerId}
                      className={cn("md:col-span-2", changedField("customer"))}
                    >
                      <CustomerPicker
                        value={v.customer}
                        onChange={(c) => void chooseCustomer(c)}
                        search={searchCustomers}
                        recent={recentCustomers}
                        onNew={canAddCustomer && addCustomer && !customerLocked ? (typed) => setAdding(typed) : undefined}
                        error={s.errors?.customerId}
                        disabled={!!customerLocked}
                        disabledReason={customerLocked}
                      />
                      {changedNote("customer")}
                    </Field>
                    <Field
                      label={
                        <>
                          Contact
                          {/* The main contact is chosen for you, and says so. */}
                          {mainContact && (
                            <Badge size="sm" tone="primary" className={changedField("contactId")}>
                              Main contact
                            </Badge>
                          )}
                        </>
                      }
                      htmlFor="contactId"
                      error={s.errors?.contactId ?? (contactsFailed ? [`Could not load ${contactsFailed}: choose the customer again to try once more.`] : undefined)}
                    >
                      <Select id="contactId" value={v.contactId} onChange={(e) => set("contactId", e.target.value)} disabled={!v.customer}>
                        <option value="">{v.customer ? "None" : "Choose a customer first"}</option>
                        {contacts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {contactLine(c)}
                          </option>
                        ))}
                      </Select>
                      {changedNote("contactId")}
                    </Field>
                    <Field
                      label="Responsible person"
                      htmlFor="assigneeId"
                      error={s.errors?.assigneeId}
                      className={changedField("assigneeId")}
                    >
                      <Select
                        id="assigneeId"
                        value={v.assigneeId}
                        onChange={(e) => set("assigneeId", e.target.value)}
                        disabled={!canAssignOthers && v.assigneeId !== "" && v.assigneeId !== meId}
                      >
                        <option value="">Nobody yet</option>
                        {assignable.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.id === meId ? `${p.name} (me)` : p.name}
                          </option>
                        ))}
                      </Select>
                      {changedNote("assigneeId")}
                    </Field>
                                      <Field
                      label="Came by"
                      htmlFor="channel"
                      required
                      error={s.errors?.channel}
                      className={cn("md:col-span-2", changedField("channel"))}
                    >
                      <ChoiceChips
                        id="channel"
                        label="Came by"
                        value={v.channel}
                        options={INQUIRY_CHANNELS}
                        labels={CHANNEL_LABEL}
                        onChange={(c) => set("channel", c)}
                        invalid={!!s.errors?.channel}
                      />
                      {changedNote("channel")}
                    </Field>
                    <Field
                      label="Needed by"
                      htmlFor="requiredBy"
                      optional
                      error={s.errors?.requiredBy}
                      className={changedField("requiredBy")}
                    >
                      <Input id="requiredBy" type="date" value={v.requiredBy} onChange={(e) => set("requiredBy", e.target.value)} />
                      {changedNote("requiredBy")}
                    </Field>
</PanelSection>
                ))}

              {step === "items" && (
                <PanelSection quiet title="Items they asked for" first fill className="sm:grid-cols-1">
                  <LineTable
                    fill
                    rows={sheet.rows}
                    columns={ITEM_COLUMNS}
                    noun="item"
                    sheet={{ name: "Customer items", upload: itemsUpload }}
                    error={itemErrors(s.errors).length ? undefined : s.errors?.items?.[0]}
                    duplicates
                    {...sheet.handlers}
                  />
                  {itemErrors(s.errors).length > 0 && (
                    <Notice tone="bad" title={`Fix ${itemErrors(s.errors).length === 1 ? "this item" : "these items"}, then save again:`}>
                      {itemErrors(s.errors).map((e) => (
                        <span key={e} className="block">
                          {e}
                        </span>
                      ))}
                    </Notice>
                  )}
                </PanelSection>
              )}

              {step === "details" && (
                <PanelSection quiet title="What they need" first className="md:grid-cols-2 md:gap-x-5 md:gap-y-4">
                  <Field
                    label="Inquiry title"
                    htmlFor="title"
                    error={s.errors?.title}
                    className={cn("md:col-span-2", changedField("title"))}
                  >
                    <Input id="title" value={v.title} onChange={(e) => set("title", e.target.value)} maxLength={200} />
                    {/* A title from the items, offered (never typed in for you); left empty, the inquiry is named this way. */}
                    {!v.title.trim() && suggestedTitle && (
                      <button
                        type="button"
                        onClick={() => set("title", suggestedTitle)}
                        className="inline-flex max-w-full items-center gap-1.5 justify-self-start rounded-full border border-dashed border-primary bg-primary-soft/50 px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary-soft"
                      >
                        <Sparkles aria-hidden className="size-3.5 shrink-0" />
                        <span className="truncate">Use “{suggestedTitle}”</span>
                      </button>
                    )}
                    {changedNote("title")}
                  </Field>
                  <Field label="Category" htmlFor="category" required error={s.errors?.category} className={changedField("category")}>
                    <Select
                      id="category"
                      value={otherCategory ? OTHER : v.category}
                      aria-invalid={!!s.errors?.category || undefined}
                      onChange={(e) => {
                        if (e.target.value === OTHER) {
                          setOtherCategory(true);
                          set("category", "");
                        } else {
                          setOtherCategory(false);
                          set("category", e.target.value);
                        }
                      }}
                    >
                      <option value="" disabled>
                        Choose…
                      </option>
                      {/* One "Other": the settings' own "Other" is the same choice as typing one. */}
                      {categories
                        .filter((c) => c.trim().toLowerCase() !== "other")
                        .map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      <option value={OTHER}>Other…</option>
                    </Select>
                    {otherCategory && (
                      <Input
                        aria-label="Category name"
                        value={v.category}
                        onChange={(e) => set("category", e.target.value)}
                        maxLength={120}
                        autoFocus
                      />
                    )}
                    {changedNote("category")}
                  </Field>
                  <Field
                    label="Priority"
                    htmlFor="priority"
                    error={s.errors?.priority}
                    className={cn(only && "md:col-span-2", changedField("priority"))}
                  >
                    <ChoiceChips
                      id="priority"
                      label="Priority"
                      value={v.priority as (typeof PRIORITIES)[number]}
                      options={PRIORITIES}
                      labels={PRIORITY_LABEL}
                      onChange={(p) => set("priority", p)}
                    />
                    {changedNote("priority")}
                  </Field>
                  <Field
                    label="What they need"
                    htmlFor="requirements"
                    required={required}
                    error={s.errors?.requirements}
                    className={cn("md:col-span-2", changedField("requirements"))}
                  >
                    <Textarea
                      id="requirements"
                      rows={7}
                      value={v.requirements}
                      onChange={(e) => set("requirements", e.target.value)}
                      className="min-h-40"
                    />
                    {changedNote("requirements")}
                  </Field>
                </PanelSection>
              )}

              {step === "files" && (
                <PanelSection quiet title="Files from the customer" first className="sm:grid-cols-1">
                  <FileZone
                    label="Add files"
                    big
                    disabled={uploading}
                    onFiles={(list) =>
                      setStaged((x) => [
                        ...x,
                        ...list.map((file) => ({ key: rowKey(), file, kind: kindNext, note: "", progress: null, error: null })),
                      ])
                    }
                    kind={
                      <Select size="sm"
                        aria-label="What kind of file"
                        value={kindNext}
                        onChange={(e) => setKindNext(e.target.value as AttachmentKind)}
                        className="w-auto text-md"
                      >
                        {NEW_KINDS.map((k) => (
                          <option key={k} value={k}>
                            {KIND_WORD[k]}
                          </option>
                        ))}
                      </Select>
                    }
                  >
                    {(files.length > 0 || staged.length > 0) && (
                      <>
                        {files.map((f) => (
                          <FileRow
                            key={f.id}
                            name={f.fileName}
                            meta={f.meta}
                            actions={
                              <>
                                <a
                                  href={`/files/${f.id}?view=1`}
                                  className={buttonClass("ghost", "icon-xs")}
                                  aria-label={`View ${f.fileName}`}
                                >
                                  <Eye aria-hidden />
                                </a>
                                {f.remove && (
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    onClick={() => setAsking(f)}
                                    aria-label={`Remove ${f.fileName}`}
                                    className="text-bad hover:text-bad"
                                  >
                                    <Trash2 aria-hidden />
                                  </Button>
                                )}
                              </>
                            }
                          />
                        ))}
                        {staged.map((f) => (
                          <FileRow
                            key={f.key}
                            name={f.file.name}
                            meta={
                              f.error ? (
                                <span className="text-bad">{f.error}</span>
                              ) : (
                                `${fileSize(f.file.size)}${f.progress === null ? "" : ` · uploading ${f.progress}%`}`
                              )
                            }
                            tag={
                              <KindSelect
                                f={f}
                                disabled={uploading}
                                onChange={(kind) => setStaged((x) => x.map((y) => (y.key === f.key ? { ...y, kind } : y)))}
                                className="max-sm:hidden"
                              />
                            }
                            actions={
                              <>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  onClick={() => (viewer ? viewer.open([{ key: f.file.name, name: f.file.name, href: blobOf(f.file), type: f.file.type, size: f.file.size }]) : open(f.file, false))}
                                  aria-label={`View ${f.file.name}`}
                                >
                                  <Eye aria-hidden />
                                </Button>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  onClick={() => open(f.file, true)}
                                  aria-label={`Download ${f.file.name}`}
                                >
                                  <Download aria-hidden />
                                </Button>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={uploading}
                                  onClick={() => setStaged((x) => x.filter((y) => y.key !== f.key))}
                                  aria-label={`Remove ${f.file.name}`}
                                  className="text-bad hover:text-bad"
                                >
                                  <Trash2 aria-hidden />
                                </Button>
                              </>
                            }
                          >
                            {/* A phone has no room beside the name: the kind goes under it. */}
                            <KindSelect
                              f={f}
                              disabled={uploading}
                              onChange={(kind) => setStaged((x) => x.map((y) => (y.key === f.key ? { ...y, kind } : y)))}
                              className="sm:hidden"
                            />
                            {f.progress !== null && f.progress < 100 && !f.error && (
                              <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-line">
                                <span className="block h-1 bg-primary-solid transition-[width]" style={{ width: `${f.progress}%` }} />
                              </span>
                            )}
                          </FileRow>
                        ))}
                      </>
                    )}
                  </FileZone>
                </PanelSection>
              )}

              {step === "changes" && (
                <div className="flex flex-col gap-3.5">
                  {total ? (
                    <div
                      role="table"
                      aria-label="What changed"
                      className="overflow-hidden rounded-xl border border-line text-md max-sm:[&>[role=row]:nth-child(2)]:border-t-0"
                    >
                      <div role="row" className={cn(CHANGE_ROW, "h-9 border-t-0 bg-surface-2 py-0 text-xs font-semibold text-text-2 max-sm:hidden")}>
                        <span role="columnheader">Part</span>
                        <span role="columnheader">What</span>
                        <span role="columnheader">Was</span>
                        <span role="columnheader">Now</span>
                        <span role="columnheader">
                          <span className="sr-only">Undo</span>
                        </span>
                      </div>
                      {fieldChanges.map((c) => (
                        <div role="row" key={c.key} className={CHANGE_ROW}>
                          <span role="cell" className="text-text-2 max-sm:hidden">
                            {PART_OF[c.key]}
                          </span>
                          <span role="cell" className="min-w-0">
                            <span className="text-text-2 sm:text-text">
                              <span className="sm:hidden">{PART_OF[c.key]} · </span>
                              {c.label}
                            </span>
                            {/* A phone has no room for two more columns: old → new under the name. */}
                            <span className="block sm:hidden">
                              <Was was={c.from} /> → <Now now={c.to} />
                            </span>
                          </span>
                          <span role="cell" title={c.from} className="min-w-0 truncate max-sm:hidden">
                            <Was was={c.from} />
                          </span>
                          <span role="cell" title={c.to} className="min-w-0 truncate max-sm:hidden">
                            <Now now={c.to} />
                          </span>
                          <span role="cell" className="text-right">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => undo(c.key)}
                              className="text-primary hover:text-primary"
                              aria-label={`Undo: ${c.label}`}
                            >
                              Undo
                            </Button>
                          </span>
                        </div>
                      ))}
                      {itemChanges.length > 0 && (
                        <div role="row" className={CHANGE_ROW}>
                          <span role="cell" className="text-text-2 max-sm:hidden">
                            Items
                          </span>
                          <span role="cell" className="flex min-w-0 flex-col gap-0.5 sm:col-span-3">
                            <span className="text-text-2 sm:hidden">Items</span>
                            {itemChanges.slice(0, 8).map((x) => (
                              <span key={x}>{x}</span>
                            ))}
                            {itemChanges.length > 8 && <span className="text-text-2">and {itemChanges.length - 8} more</span>}
                          </span>
                          <span role="cell" className="text-right">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => sheet.reset()}
                              className="text-primary hover:text-primary"
                              aria-label="Undo the changes to the items"
                            >
                              Undo
                            </Button>
                          </span>
                        </div>
                      )}
                      {staged.length > 0 && (
                        <div role="row" className={CHANGE_ROW}>
                          <span role="cell" className="text-text-2 max-sm:hidden">
                            Files
                          </span>
                          <span role="cell" className="min-w-0 sm:col-span-3">
                            <span className="text-text-2 sm:hidden">Files · </span>
                            {staged.length} to add: {staged.map((f) => f.file.name).join(", ")}
                          </span>
                          <span role="cell" className="text-right">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => setStaged([])}
                              className="text-primary hover:text-primary"
                              aria-label="Undo the files to add"
                            >
                              Undo
                            </Button>
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <EmptyLine>Nothing changed.</EmptyLine>
                  )}
                </div>
              )}
              {step === "review" && (
                <ReviewBoxes
                  v={v}
                  contacts={contacts}
                  people={people}
                  meId={meId}
                  rows={sheet.rows}
                  files={[
                    ...files.map((f) => ({ key: f.id, name: f.fileName, meta: f.meta })),
                    ...staged.map((f) => ({ key: f.key, name: f.file.name, meta: ATTACHMENT_KIND_LABEL[f.kind] })),
                  ]}
                  onEdit={(k) => setStep(k)}
                />
              )}
            </StepsFrame>
          </>
        )}
      </ActionForm>
      {asking && (
        <ConfirmDialog
          title={`Remove ${asking.fileName}?`}
          confirmLabel="Remove the file"
          cancelLabel="Keep it"
          danger
          busy={removing}
          onCancel={() => setAsking(null)}
          onConfirm={() =>
            startRemove(async () => {
              const r = await asking.remove!();
              setAsking(null);
              if (r.ok) router.refresh();
              else toast({ kind: "fail", message: r.message ?? "The file was not removed." });
            })
          }
        >
          <WhatHappens lines={["The file leaves this inquiry. Nothing else changes."]} />
        </ConfirmDialog>
      )}
    </PanelBody>
  );
}
