"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { Button, cn } from "@kebo/ui";
import type { CustomerInput, SupplierInput, ImportResult } from "@kebo/shared";
import type { ReadSheet } from "@/lib/sheet-spec";
import { Modal } from "@/components/common/dialog";
import { ExcelMenu } from "./excel-menu";
import { customersFromSheet, customersTemplate, suppliersFromSheet, suppliersTemplate, type PartyRead } from "./party-sheets";

type ImportAction<T> = (items: T[], fileName: string) => Promise<{ ok: true; result: ImportResult } | { ok: false; message: string }>;

type Props =
  | { kind: "customers"; importAction?: ImportAction<CustomerInput>; exportHref?: string }
  | { kind: "suppliers"; importAction?: ImportAction<SupplierInput>; exportHref?: string };

/**
 * The Excel button on the customers or suppliers list: a template, a filled
 * file shown to check (new ones only are added, together), and an export.
 */
export function PartyExcel(props: Props) {
  const { kind, importAction, exportHref } = props;
  const [review, setReview] = useState<{ file: string; read: PartyRead<CustomerInput | SupplierInput> } | null>(null);
  const one = kind === "customers" ? "customer" : "supplier";
  const many = kind;

  const upload = (sheet: ReadSheet, file: string) =>
    setReview({ file, read: kind === "customers" ? customersFromSheet(sheet) : suppliersFromSheet(sheet) });

  return (
    <>
      <ExcelMenu
        noun={many}
        template={importAction ? (kind === "customers" ? customersTemplate : suppliersTemplate) : undefined}
        onUpload={importAction ? upload : undefined}
        exportHref={exportHref}
      />
      {review && importAction && (
        <PartyReview
          file={review.file}
          read={review.read}
          one={one}
          many={many}
          add={(items) => (importAction as ImportAction<CustomerInput | SupplierInput>)(items, review.file)}
          onClose={() => setReview(null)}
        />
      )}
    </>
  );
}

/** The rows of an uploaded file, to check before they are added (exported for its test). */
export function PartyReview({
  file,
  read,
  one,
  many,
  add,
  onClose,
}: {
  file: string;
  read: PartyRead<CustomerInput | SupplierInput>;
  one: string;
  many: string;
  add: (items: (CustomerInput | SupplierInput)[]) => ReturnType<ImportAction<CustomerInput | SupplierInput>>;
  onClose: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);
  const good = read.items.filter((i) => i.input);
  const bad = read.items.length - good.length;
  const count = (k: number, word = one) => `${k} ${k === 1 ? word : `${word}s`}`;
  const asking = !done && !read.error;

  const go = async () => {
    setBusy(true);
    setError(null);
    const r = await add(good.map((i) => i.input!));
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setDone(r.result);
    router.refresh();
  };

  // A window like every other (Modal): Tab stays in it; Escape, ✕, Back or a click beside it close it (not while
  // adding), and the focus goes back to the Excel button.
  return (
    <Modal
      title={done ? `${count(done.added)} added` : `New ${many} from ${file}`}
      sub={asking ? `${count(good.length)} to add.` : undefined}
      onClose={onClose}
      busy={busy}
      size="lg"
      cancel={false}
      footer={
        <>
          {asking && <span className="mr-auto min-w-0 text-xs text-muted max-md:basis-full">Only new {many} are added; any already here are left out.</span>}
          {error && (
            <span role="alert" className="text-xs text-bad max-md:basis-full">
              {error}
            </span>
          )}
          <Button variant="secondary" data-window-cancel="" onClick={onClose} disabled={busy}>
            {asking ? "Cancel" : "Close"}
          </Button>
          {asking && (
            <Button variant="primary" onClick={() => void go()} disabled={!good.length || busy}>
              {busy ? "Adding…" : `Add ${count(good.length)}`}
            </Button>
          )}
        </>
      }
    >
      {read.error ? (
        <p className="text-sm text-bad">{read.error}</p>
      ) : done ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="flex items-center gap-2 text-ok">
            <CheckCircle2 className="size-4" aria-hidden /> {count(done.added)} added. Each is in History as added from {file}.
          </p>
          {done.skipped.length > 0 && (
            <div>
              <p className="font-medium">{count(done.skipped.length)} already here, left out:</p>
              <ul className="mt-1 list-disc pl-5 text-text-2">
                {done.skipped.map((s) => (
                  <li key={s.name}>
                    {s.name}: {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {(bad > 0 || read.unused.length > 0) && (
            <p className="text-sm">
              {bad > 0 && <span className="text-bad">{count(bad)} with a problem {bad === 1 ? "is" : "are"} left out: fix the file and upload it again. </span>}
              {read.unused.length > 0 && <span className="text-muted">Not used: {read.unused.map((h) => `“${h}”`).join(", ")}.</span>}
            </p>
          )}
          <ol className="divide-y divide-line rounded-lg border border-line text-sm">
            {read.items.map((i) => (
              <li key={i.rows.join()} className={cn("flex items-start justify-between gap-3 px-3 py-2", i.problem && "bg-bad-soft/50")}>
                <span className="min-w-0">
                  <span className="block font-medium">{i.name}</span>
                  {i.detail && <span className="block text-xs text-muted">{i.detail}</span>}
                  {i.problem && (
                    <span className="block text-xs text-bad">
                      Row {i.rows.join(", ")}: {i.problem}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-muted tabular">row {i.rows.join(", ")}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Modal>
  );
}
