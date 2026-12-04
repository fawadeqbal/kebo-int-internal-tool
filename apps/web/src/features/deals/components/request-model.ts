
import { CircleCheck, FileText, History, List, Paperclip, UserRound } from "lucide-react";
import {
  CHANNEL_LABEL,
  PRIORITY_LABEL,
  REASON_CHOICES,
} from "@kebo/shared";
import { changeCount, changeLine } from "@/components/common/change-words";
import { date } from "@/lib/format";
import type { ActionState } from "@/lib/actions";
import type { ContactOption, DealFormValues, PersonWithRole } from "@/lib/types-deals";
import type { LineRow } from "@/components/lines/line-table";

export type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

export const OTHER = "__other__";

export { ITEM_COLUMNS } from "./items-sheet";

/** What the window sends: the request's own values (the items go with them, see the Items step). */
export function payload(v: DealFormValues) {
  return {
    customerId: v.customer?.id ?? "",
    contactId: v.contactId || null,
    channel: v.channel,
    category: v.category.trim(),
    title: v.title.trim() || null,
    requirements: v.requirements.trim() || null,
    priority: v.priority,
    requiredBy: v.requiredBy || null,
    assigneeId: v.assigneeId || null,
  };
}

/** A file the inquiry already has (the edit window lists them, with Remove). */
export interface RequestFile {
  id: string;
  fileName: string;
  /** "URS · 12 Nov 2026". */
  meta: string;
  /** Removes it (null: this person may not). */
  remove: (() => Promise<ActionState>) | null;
}

/** The inquiry's window in steps (design 17 Nov): who asked, their items, the details, their files, then Review (a new one). */
export type RequestStep = "customer" | "items" | "details" | "files" | "review" | "changes";

export const REQUEST_STEPS: { key: RequestStep; label: string }[] = [
  { key: "customer", label: "Customer" },
  { key: "items", label: "Items" },
  { key: "details", label: "Details" },
  { key: "files", label: "Files" },
  { key: "review", label: "Review" },
  { key: "changes", label: "Changes" },
];

/** "3 items, 2 parts": the lines of a list, its parts counted apart. */
export function itemsCount(rows: Pick<LineRow, "parentKey">[]) {
  const parts = rows.filter((r) => r.parentKey).length;
  const items = rows.length - parts;
  return [`${items} item${items === 1 ? "" : "s"}`, parts ? `${parts} part${parts === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
}

/** The lines numbered as the page shows them: 1, 2, 2.1, 2.2, 3. */
export function numbered<T extends Pick<LineRow, "key" | "parentKey">>(rows: T[]): (T & { no: string })[] {
  const top = new Map<string, number>();
  const parts = new Map<string, number>();
  let n = 0;
  return rows.map((r) => {
    if (!r.parentKey) {
      top.set(r.key, ++n);
      return { ...r, no: String(n) };
    }
    const k = (parts.get(r.parentKey) ?? 0) + 1;
    parts.set(r.parentKey, k);
    return { ...r, no: `${top.get(r.parentKey) ?? "?"}.${k}` };
  });
}

export const personName = (people: PersonWithRole[], id: string, meId: string) =>
  id ? `${people.find((p) => p.id === id)?.name ?? "Someone"}${id === meId ? " (me)" : ""}` : "Nobody yet";

/** The side bar's icons (design 18 Nov). */
export const STEP_ICON: Record<string, typeof UserRound> = {
  customer: UserRound,
  items: List,
  details: FileText,
  files: Paperclip,
  review: CircleCheck,
  changes: History,
};

/** A row of the Changes table: Part · What · Was · Now · Undo on fixed columns; on a phone, What and Undo. */
export const CHANGE_ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-line px-4 py-2 sm:grid-cols-[6.5rem_minmax(0,1fr)_minmax(0,9.5rem)_minmax(0,9.5rem)_4rem]";

/** One change in an edit: which field, its name, and old → new in words. */
export type Change = { key: keyof DealFormValues; label: string; from: string; to: string };

export const PART_OF: Record<keyof DealFormValues, string> = {
  customer: "Customer",
  contactId: "Customer",
  channel: "Customer",
  requiredBy: "Customer",
  assigneeId: "Customer",
  title: "Details",
  category: "Details",
  priority: "Details",
  requirements: "Details",
};

/** The quick reasons offered: for another customer, for the items, else for a value changed (shared reasons list). */
export const REASONS = (customer: boolean, items: boolean): string[] =>
  customer
    ? [...REASON_CHOICES.customer, "Mistake fixed"]
    : items
      ? ["Customer changed the list", "Customer changed the quantity", "Typed wrong", "Mistake fixed"]
      : ["Customer asked for it", "Typed wrong", "Mistake fixed"];

/** Each field of the request that differs from how it was saved, old → new in words. */
export function changeList(
  a: DealFormValues,
  b: DealFormValues,
  o: { contacts: ContactOption[]; people: PersonWithRole[]; meId: string },
): Change[] {
  const contact = (id: string) => (id ? (o.contacts.find((c) => c.id === id)?.name ?? "another contact") : "");
  const pr = (p: string) => PRIORITY_LABEL[p as keyof typeof PRIORITY_LABEL] ?? p;
  const short = (t: string) => (t.trim() ? (t.trim().length > 40 ? `${t.trim().slice(0, 40)}…` : t.trim()) : "");
  const all: Change[] = [
    { key: "customer", label: "Customer", from: a.customer?.name ?? "", to: b.customer?.name ?? "" },
    { key: "contactId", label: "Contact", from: a.customer?.id === b.customer?.id ? contact(a.contactId) : "", to: contact(b.contactId) },
    { key: "channel", label: "Came by", from: CHANNEL_LABEL[a.channel], to: CHANNEL_LABEL[b.channel] },
    {
      key: "requiredBy",
      label: "Needed by",
      from: a.requiredBy ? date(a.requiredBy) : "",
      to: b.requiredBy ? date(b.requiredBy) : "",
    },
    {
      key: "assigneeId",
      label: "Responsible person",
      from: personName(o.people, a.assigneeId, o.meId),
      to: personName(o.people, b.assigneeId, o.meId),
    },
    { key: "title", label: "Inquiry title", from: short(a.title), to: short(b.title) },
    { key: "category", label: "Category", from: a.category.trim(), to: b.category.trim() },
    { key: "priority", label: "Priority", from: pr(a.priority), to: pr(b.priority) },
    { key: "requirements", label: "What they need", from: short(a.requirements), to: short(b.requirements) },
  ];
  return all.filter((c) =>
    c.key === "customer"
      ? a.customer?.id !== b.customer?.id
      : c.key === "contactId"
        ? a.customer?.id === b.customer?.id && a.contactId !== b.contactId
        : c.key === "title" || c.key === "requirements" || c.key === "category"
          ? a[c.key].trim() !== b[c.key].trim()
          : a[c.key] !== b[c.key],
  );
}

/**
 * What closing the window now would lose, a line each: a new inquiry lists what was filled in
 * ("Customer: Techtribe"); an edit lists each change, old → new ("Came by: Email → WhatsApp").
 */
export function lostLines(
  a: DealFormValues,
  b: DealFormValues,
  o: {
    contacts: ContactOption[];
    people: PersonWithRole[];
    meId: string;
    items: LineRow[];
    itemsDirty: boolean;
    itemChanges: number;
    staged: number;
    create: boolean;
  },
): string[] {
  const contact = (id: string) => (id ? (o.contacts.find((c) => c.id === id)?.name ?? "another contact") : "");
  const fields: [string, string, string][] = [
    ["Customer", a.customer?.name ?? "", b.customer?.name ?? ""],
    ["Contact", contact(a.contactId), contact(b.contactId)],
    ["Came by", CHANNEL_LABEL[a.channel], CHANNEL_LABEL[b.channel]],
    ["Needed by", a.requiredBy ? date(a.requiredBy) : "", b.requiredBy ? date(b.requiredBy) : ""],
    ["Responsible person", personName(o.people, a.assigneeId, o.meId), personName(o.people, b.assigneeId, o.meId)],
    ["Inquiry title", a.title.trim(), b.title.trim()],
    ["Category", a.category.trim(), b.category.trim()],
    [
      "Priority",
      PRIORITY_LABEL[a.priority as keyof typeof PRIORITY_LABEL] ?? a.priority,
      PRIORITY_LABEL[b.priority as keyof typeof PRIORITY_LABEL] ?? b.priority,
    ],
    [
      "What they need",
      a.requirements.trim() ? "written" : "",
      b.requirements.trim() ? (a.requirements.trim() ? "changed" : "written") : "",
    ],
  ];
  const out = fields
    .filter(([label, x, y], k) =>
      k === 1 && a.customer?.id !== b.customer?.id
        ? false
        : label === "What they need"
          ? a.requirements.trim() !== b.requirements.trim()
          : x !== y,
    )
    .map(([label, x, y]) => (o.create ? `${label}: ${y}` : changeLine(label, x, y)));
  if (o.create ? o.items.length > 0 : o.itemsDirty)
    out.push(o.create ? `Items: ${itemsCount(o.items)}` : `Items: ${changeCount({ changed: o.itemChanges })}`);
  if (o.staged) out.push(`Files: ${o.staged} to add`);
  return out;
}

export const DETAIL_FIELDS = new Set(["title", "category", "priority", "requirements"]);
