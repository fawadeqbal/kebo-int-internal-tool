"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { FileText } from "lucide-react";
import { capsClass, linkClass } from "@kebo/ui";
import {
  choicesOf,
  PaperStage,
  usePaperView,
  withLook,
  type DocState,
  type PaperLook,
  type WindowItem,
} from "@/components/window/doc-window";
import { EmailButton, ShareButton, type Outgoing, type Recipient } from "@/components/send/send";
import { emailOutAction, noteSentAction, noteSharedAction, type Going } from "@/lib/send-actions";
import type { ActionState } from "@/lib/actions";
import type { PaperChecks } from "@/lib/types-papers";
import type { PaperOp } from "@/features/orders/papers-actions";
import type { PaperLineRow } from "./papers-table";
import { rememberOpener } from "@/components/window/focus-return";

/** paperAction bound to the order, the paper and its ref: (op, paper id, …). */
export type PaperRun = (op: PaperOp, paperId: string | null, prev: ActionState, form: FormData) => Promise<ActionState>;

export type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** What the window shows: one of the order's documents, by what it is. */
export type OrderDocItem =
  | { type: "make"; p: PaperChecks; run: PaperRun; text?: { subject: string; text: string } }
  | { type: "own"; row: PaperLineRow; canMake: boolean; issue?: Action }
  | { type: "quotation"; row: PaperLineRow }
  | {
      type: "upload";
      row: PaperLineRow;
      canRecord: boolean;
      add: Action;
      update?: Action;
      dealId: string;
      today: string;
      shipNumber: string | null;
    };

export interface OrderWindowProps {
  order: { id: string; refNo: string; customer: string };
  doc: OrderDocItem;
  /** The order's documents (the strip and ‹ ›) and which one this is (its row's key); `out`: how a final one goes out. */
  items: { key: string; name: string; state: DocState; href: string; out?: Outgoing | null }[];
  current: string | null;
  /** The window's own address (no way back): the link for the team. */
  self: string;
  back: string;
  /** Who it goes to (the customer's main contact; none for a supplier's paper). */
  to: Recipient | null;
  sender: string;
  today: string;
  /** How it opened: a version, a copy, a language. */
  look: { v: string | null; copy: string | null; lang: string | null };
}

/** What every order window shares: closing back where it was opened, and the order's documents. */
export function useOrderWindow(props: OrderWindowProps) {
  const router = useRouter();
  const { back } = props;
  // Back where it was opened, and the focus on the link that opened it (the window is a page of its own).
  const close = useCallback(() => {
    rememberOpener(back);
    router.push(back);
  }, [router, back]);
  const at = props.items.findIndex((x) => x.key === props.current);
  const items: WindowItem[] =
    at < 0 ? [] : props.items.map((x) => ({ key: x.key, name: x.name, state: x.state, go: () => router.replace(x.href, { scroll: false }) }));
  return { router, close, items, at: Math.max(0, at) };
}

/** A paper of ours in the window: its frame, how it is shown (copy, language, zoom), its PDF as shown, Print. */
export function usePaper(base: string, pdfBase: string, first: PaperLook) {
  const frame = useRef<HTMLIFrameElement>(null);
  const view = usePaperView();
  const [look, setLook] = useState<PaperLook>(first);
  const src = withLook(base, look);
  const info = view.info;
  const shownAs = info?.choices?.flatMap((c) => c.options.filter((o) => o.on).map((o) => o.word)).join(" · ");
  return {
    src,
    /** The PDF as shown: the paper says it once it loads (its copy, its language). */
    pdf: info?.pdfHref ?? withLook(pdfBase, look),
    detail: [shownAs, view.pages ? `${view.pages.of} page${view.pages.of === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ") || "PDF",
    note: info?.note ?? null,
    excel: info?.excelHref ?? null,
    print: () => frame.current?.contentWindow?.print(),
    stage: (title: string) => <PaperStage src={src} title={title} frame={frame} {...view.stage} />,
    view: { choices: choicesOf(info, setLook), zoom: view.zoom, pages: view.pages },
    /** The same page on its own, for Open in a new tab. */
    alone: () => window.open(src.replace(/([?&])embed=1&?/, "$1").replace(/[?&]$/, ""), "_blank", "noopener"),
  };
}

export const goingOf = (x: Outgoing): Going => ({ key: x.key, name: x.name, download: x.download, paper: x.paper ?? null, file: x.file ?? null });

/**
 * Share and Email for one of the order's documents (design "Email and Share", 26 Nov 2026): the panel's foot,
 * Email strong (sending is the next step). Email can take the order's other final documents along (under Include);
 * each send is noted in the order's History.
 */
export function useOrderPair(
  props: OrderWindowProps,
  what: Outgoing,
  name: string,
  text?: { subject: string; text: string },
  /** "our proforma" for a paper we make, "the bill of lading" for one others issue. */
  whose: "our" | "the" = "our",
) {
  const { order, to, sender } = props;
  const others = props.items.flatMap((x) => (x.out && x.key !== props.current && x.out.download !== what.download ? [x.out] : []));
  const items = [what, ...others];
  const on = { order: order.id };
  const going = items.map(goingOf);
  const message =
    text?.text ??
    `Dear ${to?.name ?? "Sir/Madam"},\n\nPlease find attached ${whose} ${name.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())} for order ${order.refNo}.\n\nBest regards,\n${sender}`;
  const foot = (
    <>
      <ShareButton
        items={[what]}
        message={message.replace(/\n\nBest regards,[\s\S]*$/, "")}
        to={to}
        link={props.self}
        noteAction={noteSharedAction.bind(null, on, [goingOf(what)])}
      />
      <EmailButton
        strong
        label={to?.name ? `Email ${to.name}` : "Email"}
        title={`Email the ${name.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`}
        description={`${order.refNo} · ${order.customer}`}
        items={items}
        to={to}
        subject={(chosen) => text?.subject ?? (chosen.length > 1 ? `${name} and ${chosen.length - 1} more · order ${order.refNo}` : `${name} · order ${order.refNo}`)}
        message={message}
        emailAction={emailOutAction.bind(null, on, going)}
        markAction={noteSentAction.bind(null, on, going)}
        today={props.today}
      />
    </>
  );
  return { foot };
}

/** The panel's tab: the first one of its state until another is picked (a new state opens its own first tab). */
export function useTab(first: string) {
  const [picked, setPicked] = useState({ first, tab: first });
  return [picked.first === first ? picked.tab : first, (tab: string) => setPicked({ first, tab })] as const;
}

/** Label · value, left of each other (the app's one facts style). */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-md">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="min-w-24 text-text-2">{k}</dt>
          <dd className="min-w-0 font-medium break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The versions of a paper: the one shown, and Show for the others (the page changes in place). */
export function Versions({ list, shown, onShow }: { list: { n: number; words: string }[]; shown: number; onShow: (n: number) => void }) {
  if (list.length < 2) return null;
  return (
    <section aria-label="Versions">
      <h3 className={capsClass}>Versions</h3>
      <ul className="mt-1 flex flex-col divide-y divide-line text-md">
        {list.map((v) => (
          <li key={v.n} className="flex min-h-10 items-center justify-between gap-2">
            <span>
              Version {v.n} · {v.words}
            </span>
            {v.n === shown ? (
              <span className="text-xs font-semibold text-ok">Showing</span>
            ) : (
              <button type="button" className={linkClass} onClick={() => onShow(v.n)}>
                Show
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where the page shows something other than a paper (a file not uploaded yet, one kept elsewhere). */
export function StageCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="absolute inset-0 grid place-items-center p-6">
      <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-2xl border border-line bg-surface px-6 py-7 text-center shadow-card">
        <span aria-hidden className="grid size-14 place-items-center rounded-2xl bg-surface-2 text-text-2">
          <FileText className="size-7" />
        </span>
        <p className="text-lead font-bold">{title}</p>
        <div className="text-md text-text-2">{children}</div>
      </div>
    </div>
  );
}

export const versionOf = (v: string | null) => (v && /^\d{1,3}$/.test(v) ? Number(v) : null);

/* ---------------------------------------------------------------- a paper the app makes */
