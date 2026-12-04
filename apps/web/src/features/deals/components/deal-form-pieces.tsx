"use client";

import { type KeyboardEvent, type ReactNode } from "react";
import { FileText, Pencil } from "lucide-react";
import {
  CHANNEL_LABEL,
  PRIORITY_LABEL,
  type AttachmentKind,
} from "@kebo/shared";
import { boxHeadClass, boxTitleClass, Button, Card, cn, Select } from "@kebo/ui";
import { countryName } from "@/lib/countries";
import { date } from "@/lib/format";
import type { ContactOption, DealFormValues, PersonWithRole } from "@/lib/types-deals";
import { type Staged } from "@/components/files/upload";
import type { LineRow } from "@/components/lines/line-table";
import { type RequestStep, itemsCount, numbered, personName } from "./request-model";

/** The kinds of file a customer sends, in the order the select lists them. */
export const NEW_KINDS: AttachmentKind[] = ["urs", "drawing", "photo", "specification", "other"];

export const KIND_WORD: Partial<Record<AttachmentKind, string>> = {
  urs: "URS (requirements)",
  drawing: "Drawing",
  photo: "Photo",
  specification: "Specification",
  other: "Other",
};

/** What kind a file about to go up is (URS, drawing, photo…), changeable until it is saved. */
export function KindSelect({
  f,
  disabled,
  onChange,
  className,
}: {
  f: Staged;
  disabled?: boolean;
  onChange: (k: AttachmentKind) => void;
  className?: string;
}) {
  return (
    <Select size="sm"
      aria-label={`What kind of file is ${f.file.name}`}
      value={f.kind}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as AttachmentKind)}
      className={cn("w-auto text-md", className)}
    >
      {NEW_KINDS.map((k) => (
        <option key={k} value={k}>
          {KIND_WORD[k]}
        </option>
      ))}
    </Select>
  );
}

/** A file not uploaded yet, at a link of this page only (the viewer shows it; freed ten minutes later). */
export function blobOf(file: File) {
  const url = URL.createObjectURL(file);
  setTimeout(() => URL.revokeObjectURL(url), 600_000);
  return url;
}

/** Shows (or downloads) a file that is not uploaded yet. */
export function open(file: File, download: boolean) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  if (download) a.download = file.name;
  else a.target = "_blank";
  a.rel = "noopener";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Enter in these small inputs must not save the whole inquiry. */
export const noSubmit = (e: KeyboardEvent) => {
  if (e.key === "Enter") e.preventDefault();
};

/** The inquiry as its page will show it (design rules 18 Nov): the same boxes, each with Edit back to its step. */
export function ReviewBoxes({
  v,
  contacts,
  people,
  meId,
  rows,
  files,
  onEdit,
}: {
  v: DealFormValues;
  contacts: ContactOption[];
  people: PersonWithRole[];
  meId: string;
  rows: LineRow[];
  files: { key: string; name: string; meta: string }[];
  onEdit: (step: RequestStep) => void;
}) {
  const contact = contacts.find((c) => c.id === v.contactId);
  const missing = (what: string) => <span className="font-semibold text-bad">{what}</span>;
  const lines = numbered(rows);
  return (
    <div className="flex flex-col gap-3.5">
      <div className="grid gap-3.5 md:grid-cols-2 md:items-start">
        <ReviewBox title="Customer" onEdit={() => onEdit("customer")}>
          <Facts
            rows={[
              ["Customer", v.customer ? [v.customer.name, countryName(v.customer.country)].join(" · ") : missing("Not chosen yet")],
              ["Contact", contact ? [contact.name, contact.email ?? contact.whatsapp ?? contact.phone].filter(Boolean).join(" · ") : "—"],
              ["Came by", CHANNEL_LABEL[v.channel]],
              ["Needed by", v.requiredBy ? date(v.requiredBy) : "—"],
              ["Responsible", personName(people, v.assigneeId, meId)],
            ]}
          />
        </ReviewBox>
        <ReviewBox title="Details" onEdit={() => onEdit("details")}>
          <Facts
            rows={[
              ["Inquiry title", v.title.trim() || "—"],
              ["Category", v.category.trim() || missing("Not chosen yet")],
              ["Priority", PRIORITY_LABEL[v.priority as keyof typeof PRIORITY_LABEL] ?? v.priority],
              [
                "What they need",
                v.requirements.trim() ? (
                  <span className="line-clamp-3 whitespace-pre-line">{v.requirements.trim()}</span>
                ) : rows.length ? (
                  "—"
                ) : (
                  missing("Write it, or add items")
                ),
              ],
            ]}
          />
        </ReviewBox>
      </div>
      <ReviewBox title="Items" count={rows.length ? itemsCount(rows) : undefined} onEdit={() => onEdit("items")}>
        {lines.length ? (
          <ul className="text-md">
            {lines.map((r) => (
              <li
                key={r.key}
                className={cn("flex items-baseline gap-3 border-t border-line px-4 py-2 first:border-t-0", r.parentKey && "pl-9")}
              >
                <span className="w-7 shrink-0 text-text-2 tabular">{r.no}</span>
                <span className="min-w-0 flex-1">
                  <span className={r.parentKey ? "" : "font-semibold"}>{r.values.description || "—"}</span>
                  {r.values.model && <span className="text-text-2"> · {r.values.model}</span>}
                </span>
                <span className="shrink-0 text-text-2 tabular">{[r.values.quantity, r.values.unit].filter(Boolean).join(" ")}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-3 text-sm text-text-2">None yet</p>
        )}
      </ReviewBox>
      <ReviewBox title="Files" count={files.length ? String(files.length) : undefined} onEdit={() => onEdit("files")}>
        {files.length ? (
          <div className="flex flex-wrap gap-2 px-4 py-3">
            {files.map((f) => (
              <span
                key={f.key}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2.5 py-1 text-md"
              >
                <FileText aria-hidden className="size-3.5 shrink-0 text-text-2" />
                <span className="truncate">{f.name}</span>
                <span className="shrink-0 text-xs text-text-2">{f.meta.split(" · ")[0]}</span>
              </span>
            ))}
          </div>
        ) : (
          <p className="px-4 py-3 text-sm text-text-2">None</p>
        )}
      </ReviewBox>
    </div>
  );
}

/** One box of the Review step: its name (and count), Edit, then what it holds. */
export function ReviewBox({ title, count, onEdit, children }: { title: string; count?: string; onEdit: () => void; children: ReactNode }) {
  return (
    <Card aria-label={title} className="min-w-0 overflow-hidden">
      <header className={boxHeadClass}>
        <h4 className={boxTitleClass}>{title}</h4>
        {count && <span className="text-xs text-text-2">{count}</span>}
        <span className="flex-1" />
        <Button type="button" size="xs" variant="ghost" onClick={onEdit} className="text-primary hover:text-primary">
          <Pencil aria-hidden /> Edit<span className="sr-only"> {title.toLowerCase()}</span>
        </Button>
      </header>
      {children}
    </Card>
  );
}

/** Label · value rows, the label quiet. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(6.5rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-1.5 px-4 py-3 text-md">
      {rows.map(([k, val]) => (
        <div key={k} className="contents">
          <dt className="text-text-2">{k}</dt>
          <dd className="min-w-0 font-medium break-words">{val}</dd>
        </div>
      ))}
    </dl>
  );
}
