"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import {
  type AttachmentKind,
} from "@kebo/shared";
import { ChangeHint, changeCount, changedClassOf, changeLine, changeWords, countChanges } from "@/components/common/change-words";
import { useReportDirty, useReportLost } from "@/components/common/panel";
import type { ActionState } from "@/lib/actions";
import type { ContactOption, CustomerOption, DealFormValues, PersonWithRole } from "@/lib/types-deals";
import type { QuickCustomer, QuickCustomerResult } from "@/features/deals/actions";
import { send, type Staged } from "@/components/files/upload";
import { ReasonSheet } from "@/components/edits/reason-chips";
import { editNotes } from "@/components/edits/edit-notes";
import type { DealItem } from "@/lib/types";
import type { EditCard, EditRef } from "@/lib/types-edits";
import { itemsBody, useItemRows } from "./items-sheet";
import { useFileViewer } from "@/components/files/viewer";
import { failedWhenRejected, isFailed, type Failed } from "@/lib/failed";
import { type Action, payload, type RequestFile, type RequestStep, REQUEST_STEPS, type Change, PART_OF, REASONS, changeList, lostLines } from "./request-model";

/** The inquiry window's state: the values, the steps, the changes and why, the files to send, and the save. */
export function useDealForm({
  action,
  initial,
  initialContacts,
  categories,
  people,
  meId,
  canAssignOthers,
  canAddCustomer = false,
  customerLocked,
  searchCustomers,
  recentCustomers,
  loadContacts,
  addCustomer,
  mode,
  files = [],
  items = [],
  itemsUpload = true,
  itemsEdit,
  startStep = "customer",
  only = false,
  onAllSteps,
  onSaved,
  lastChanged,
}: {
  /** Saves and answers { data: { id, refNo } }; the window then sends the files and says it is saved. */
  action: Action;
  initial: DealFormValues;
  initialContacts: ContactOption[];
  categories: string[];
  /** Who can handle it. */
  people: PersonWithRole[];
  meId: string;
  canAssignOthers: boolean;
  canAddCustomer?: boolean;
  customerLocked?: string;
  searchCustomers: (q: string) => Promise<CustomerOption[] | Failed>;
  /** The picker's "Recent", before anything is typed. */
  recentCustomers?: () => Promise<CustomerOption[] | Failed>;
  loadContacts: (customerId: string) => Promise<ContactOption[] | Failed>;
  addCustomer?: (v: QuickCustomer) => Promise<QuickCustomerResult>;
  mode: "create" | "edit";
  /** Edit: the files it already has. */
  files?: RequestFile[];
  /** Edit: the items it has (with items, "What they need" may be empty). */
  items?: DealItem[];
  /** The sheet takes an Excel file (not once a quotation went out). */
  itemsUpload?: boolean;
  /** Edit: where a change to the items is kept ("Edited n×" on the items). */
  itemsEdit?: { edit: EditRef; card?: EditCard | null };
  /** The step it opens on (the Items card's Edit: Items). */
  startStep?: RequestStep;
  /** Only that step (Edit on one part, design 17 Nov): no rail, Cancel and Save, and "All steps". */
  only?: boolean;
  onAllSteps?: () => void;
  /** Edit: "18 Nov 2026 16:05", in the bottom bar. */
  lastChanged?: string;
  /** Saved (and the files are up). */
  onSaved: (r: { id: string; refNo?: string; title?: string; customer?: string; files?: number }) => void;
}) {
  const router = useRouter();
  const viewer = useFileViewer();
  const [v, setV] = useState<DealFormValues>(initial);
  const [contacts, setContacts] = useState<ContactOption[]>(initialContacts);
  const [contactsFailed, setContactsFailed] = useState<string | null>(null);
  const chosenNow = useRef<string | null>(null);
  const [otherCategory, setOtherCategory] = useState(
    () => !!initial.category && !categories.some((c) => c.toLowerCase() === initial.category.toLowerCase()),
  );
  // "+ New customer" (with what was typed in the search): the Customer step becomes its form until added.
  const [adding, setAdding] = useState<string | null>(null);
  const [addingBusy, setAddingBusy] = useState(false);
  const newCustomer = useRef<{ save: () => void } | null>(null);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [uploading, setUploading] = useState(false);
  const [kindNext, setKindNext] = useState<AttachmentKind>("urs");
  const stagedNow = useRef(staged);
  useEffect(() => {
    stagedNow.current = staged;
  }, [staged]);
  const [created, setCreated] = useState<{ id: string; failed: string[] } | null>(null);
  const [asking, setAsking] = useState<RequestFile | null>(null);
  const [removing, startRemove] = useTransition();
  const set = <K extends keyof DealFormValues>(k: K, value: DealFormValues[K]) => setV((s) => ({ ...s, [k]: value }));
  // The window in steps (design 17 Nov): Customer · Items · Details · Files.
  const [step, setStepNow] = useState<RequestStep>(startStep);
  // The steps opened so far: only those get their tick (e2e 24 Nov: Files was ticked though Review was reached
  // straight from Details, the files never looked at).
  const [seen, setSeen] = useState<Set<RequestStep>>(() => new Set([startStep]));
  const setStep = (k: RequestStep) => {
    setStepNow(k);
    setSeen((was) => (was.has(k) ? was : new Set(was).add(k)));
  };
  // The items on a copy; changing a saved list asks why before the save (kept with the edit).
  const sheet = useItemRows(items);
  // Why (an edit with a change): picked in the window's "Why the change?" box, sent with the save.
  const [why, setWhy] = useState<string | null>(null);
  const create = mode === "create";
  // A new inquiry ends on Review (design rules 18 Nov): the whole request in its page's boxes, then Add the inquiry.
  // An edit of all parts ends on Changes instead: what changed, old → new, each with Undo, and why.
  const STEPS = REQUEST_STEPS.filter((x) => x.key !== (create ? "changes" : "review"));
  const at = Math.max(
    0,
    STEPS.findIndex((x) => x.key === step),
  );
  const last = at === STEPS.length - 1;
  const go = (k: number) => setStep(STEPS[Math.min(Math.max(k, 0), STEPS.length - 1)]!.key);

  const chooseCustomer = async (c: CustomerOption | null, known?: ContactOption[]) => {
    set("customer", c);
    set("contactId", "");
    setContacts([]);
    setContactsFailed(null);
    chosenNow.current = c?.id ?? null;
    if (!c) return;
    const read = known ?? (await loadContacts(c.id).catch(failedWhenRejected("their contacts")));
    // Another customer chosen meanwhile: its own read answers for it.
    if (chosenNow.current !== c.id) return;
    // Not read: no contact to choose, and the field says why (never "no contacts").
    setContactsFailed(isFailed(read) ? read.what : null);
    const list = isFailed(read) ? [] : read;
    setContacts(list);
    setV((s) => (s.customer?.id === c.id ? { ...s, contactId: (list.find((x) => x.isPrimary) ?? list[0])?.id ?? "" } : s));
  };

  // Saved first, then its new files go up one by one; only then the window says it is done.
  const submit: Action = async (prev, form) => {
    const r = await action(prev, form);
    if (!r.ok) return r;
    const { id, refNo } = r.data as { id: string; refNo?: string };
    // A changed list of items is kept as an edit of the items, with its reason ("Edited n×").
    const notes = editNotes();
    if (!create && sheet.dirty && itemsEdit && (why?.trim() || !itemsEdit.card?.first))
      await notes.keep({
        ...itemsEdit.edit,
        kind: why?.trim() ? "edit" : "first",
        reason: why?.trim() || undefined,
        changes: sheet.diff.changes.slice(0, 60),
        keys: sheet.diff.keys.slice(0, 500),
        lines: Object.fromEntries(Object.entries(sheet.diff.byKey).slice(0, 200)),
      });
    // Each box keeps its own history (design rules 18 Nov): what changed in Customer and in Details, with why.
    if (!create && itemsEdit && why?.trim())
      for (const [card, part] of [
        ["request.customer", "Customer"],
        ["request.details", "Details"],
      ] as const) {
        const list = fieldChanges.filter((c) => PART_OF[c.key] === part);
        if (!list.length) continue;
        await notes.keep({
          type: itemsEdit.edit.type,
          id: itemsEdit.edit.id,
          card,
          kind: "edit",
          reason: why.trim(),
          changes: list.map((c) => changeLine(c.label, c.from, c.to)),
          keys: list.map((c) => c.key),
        });
      }
    const list = stagedNow.current;
    if (list.length) {
      setUploading(true);
      const failed: string[] = [];
      for (const s of list) {
        setStaged((x) => x.map((y) => (y.key === s.key ? { ...y, progress: 0, error: null } : y)));
        const error = await send(id, s, (p) => setStaged((x) => x.map((y) => (y.key === s.key ? { ...y, progress: p } : y))));
        setStaged((x) => x.map((y) => (y.key === s.key ? { ...y, progress: error ? null : 100, error } : y)));
        if (error) failed.push(`${s.file.name}: ${error}`);
      }
      setUploading(false);
      if (failed.length) {
        setCreated({ id, failed });
        notes.tell();
        return { ok: true };
      }
    }
    onSaved({ id, refNo, title: v.title.trim() || undefined, customer: v.customer?.name, files: list.length });
    // After onSaved's own "Request saved" (one note at a time, the newest shown): a note not kept is said last.
    notes.tell();
    return { ok: true };
  };

  const contactLine = (c: ContactOption) => [c.name, c.email ?? c.whatsapp ?? c.phone].filter(Boolean).join(" · ");
  const mainContact = !!contacts.find((c) => c.id === v.contactId)?.isPrimary;
  // "Tablet press machine + 2 more": the first item and how many more (as the inquiry is named when no title is given).
  const tops = sheet.rows.filter((r) => !r.parentKey);
  const firstItem = (tops[0]?.values.description ?? "").split("\n")[0]!.trim();
  const suggestedTitle = firstItem ? `${firstItem.slice(0, 160)}${tops.length > 1 ? ` + ${tops.length - 1} more` : ""}` : "";
  const assignable = canAssignOthers ? people : people.filter((p) => p.id === meId || p.id === initial.assigneeId);
  const required = sheet.rows.length === 0;
  // The items go with the save: a new inquiry's always, an edit's when they changed.
  const body = { ...payload(v), ...(create || sheet.dirty ? { items: itemsBody(sheet.list) } : {}) };
  const itemErrors = (errors: ActionState["errors"]) =>
    Object.entries(errors ?? {})
      .filter(([k, list]) => list?.length && k.startsWith("items."))
      .map(([k, list]) => `Item ${Number(k.split(".")[1]) + 1}: ${list![0]}`)
      .filter((x, n, all) => all.indexOf(x) === n);

  // What closing now would lose, in a few words, for "Discard your change?" (design rules 18 Nov).
  const reportLost = useReportLost();
  const reportDirty = useReportDirty();
  const lost = useMemo(
    () =>
      lostLines(initial, v, {
        contacts,
        people,
        meId,
        items: sheet.rows,
        itemsDirty: sheet.dirty,
        itemChanges: sheet.diff.changes.length,
        staged: staged.length,
        create,
      }),
    [initial, v, contacts, people, meId, sheet.rows, sheet.dirty, sheet.diff.changes.length, staged.length, create],
  );
  const lostKey = lost.join("\n");
  // An edit (design rules 18 Nov): each change, the save that counts them, and why — asked only when something changed.
  const fieldChanges = useMemo(
    () => (create ? [] : changeList(initial, v, { contacts, people, meId })),
    [create, initial, v, contacts, people, meId],
  );
  const changedOf = (k: keyof DealFormValues) => fieldChanges.find((c) => c.key === k);
  const itemChanges = !create && sheet.dirty ? sheet.diff.changes : [];
  // Added is not a change (canvas group 9): an empty field filled, a new item, a file to add are counted apart,
  // and only what replaced or cleared a saved value asks Why?.
  const fieldCounts = countChanges(fieldChanges);
  const itemsAdded = itemChanges.filter((x) => x.startsWith("Added ")).length;
  const counts = { changed: fieldCounts.changed + itemChanges.length - itemsAdded, added: fieldCounts.added + itemsAdded + staged.length };
  const total = counts.changed + counts.added;
  const saveLabel = changeWords(counts);
  const reasonChoices = REASONS(
    fieldChanges.some((c) => c.key === "customer"),
    itemChanges.length > 0,
  );
  /** How many changes each part has (the side bar's counts). */
  const changesIn = (k: string) =>
    k === "customer" || k === "details"
      ? fieldChanges.filter((c) => PART_OF[c.key] === (k === "customer" ? "Customer" : "Details")).length
      : k === "items"
        ? itemChanges.length
        : k === "files"
          ? staged.length
          : k === "changes"
            ? total
            : 0;
  /** A step that still lacks what Save will ask for: not ticked as done. */
  const missingIn = (k: string) =>
    k === "customer" ? !v.customer : k === "details" ? !String(v.category ?? "").trim() || (required && !String(v.requirements ?? "").trim()) : false;
  const needWhy = !create && counts.changed > 0;
  // Something changed: Save asks why, once, in a sheet (canvas board "Why the change? at Save").
  const canSave = create || total > 0;
  const [askWhy, setAskWhy] = useState(false);
  const formId = useId();
  const undo = (k: Change["key"]) => {
    if (k === "customer") {
      set("customer", initial.customer);
      set("contactId", initial.contactId);
      setContacts(initialContacts);
    } else set(k, initial[k]);
  };
  const changedNote = (k: keyof DealFormValues) => {
    const c = changedOf(k);
    return c ? <ChangeHint was={c.from} now={c.to} onUndo={() => undo(k)} /> : null;
  };
  const changedField = (k: keyof DealFormValues) => {
    const c = changedOf(k);
    return c ? changedClassOf(c.from, c.to) : undefined;
  };
  const whySheet = (
    <ReasonSheet
      open={askWhy && needWhy}
      onClose={() => setAskWhy(false)}
      choices={reasonChoices}
      value={why ?? ""}
      onChange={(r) => setWhy(r)}
      formId={formId}
      title={counts.changed === 1 ? "Why the change?" : "Why these changes?"}
      what={`${changeCount(counts)}: ${lost.slice(0, 2).join(" · ")}`}
      saveLabel={saveLabel}
    />
  );
  useEffect(() => {
    reportLost(
      lost.length
        ? create
          ? { title: "Close without saving?", text: "This new inquiry isn’t saved yet. These will be lost:", lines: lost }
          : { lines: lost }
        : null,
    );
    // The form knows what changed: never leave it to the window comparing what is on screen (moving to another
    // step is not a change).
    reportDirty(lost.length > 0);
    return () => reportDirty(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the words, not the list's identity
  }, [lostKey, create, reportLost, reportDirty]);

  return { action, initial, initialContacts, categories, people, meId, canAssignOthers, canAddCustomer, customerLocked, searchCustomers, recentCustomers, loadContacts, addCustomer, mode, files, items, itemsUpload, itemsEdit, startStep, only, onAllSteps, onSaved, lastChanged, router, viewer, v, setV, contacts, setContacts, contactsFailed, setContactsFailed, chosenNow, otherCategory, setOtherCategory, adding, setAdding, addingBusy, setAddingBusy, newCustomer, staged, setStaged, uploading, setUploading, kindNext, setKindNext, stagedNow, created, setCreated, asking, setAsking, removing, startRemove, set, step, setStepNow, seen, setSeen, setStep, sheet, why, setWhy, create, STEPS, at, last, go, chooseCustomer, submit, contactLine, mainContact, tops, firstItem, suggestedTitle, assignable, required, body, itemErrors, reportLost, reportDirty, lost, lostKey, fieldChanges, changedOf, itemChanges, fieldCounts, itemsAdded, counts, total, saveLabel, reasonChoices, changesIn, missingIn, needWhy, canSave, askWhy, setAskWhy, formId, undo, changedNote, changedField, whySheet };
}
