"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Download, RotateCw, Share2, X } from "lucide-react";
import { Button, cn } from "@kebo/ui";
import { toast } from "@kebo/ui/client";
import { BottomSheet } from "@/components/common/bottom-sheet";
import { useBackGuard } from "@/components/common/dialog";
import { FileRow } from "@/components/common/file-zone";
import { saveHref } from "@/components/window/doc-window";
import { fileSize } from "@/lib/format";
import { lockScroll } from "@/lib/scroll-lock";
import type { Outgoing } from "./send";

/*
 * Share to the phone's own share sheet (WhatsApp, WeChat, Mail…), seen step by step. The sheet takes the files
 * themselves, so they are fetched first: a PDF is made on the server, then downloaded. Until 3 Dec this happened
 * out of sight and the share sheet just appeared, or did not (a slow PDF outlived the tap that started it, and the
 * phone refused to open the sheet). Now a window shows each file being made and downloaded (how much of how much),
 * then opens the share sheet by itself while the tap still counts, or offers Share to tap once more.
 */

/** Where one file is: being made (no size yet), downloading (how much of how much), ready, or failed and why. */
export type FileStep =
  | { step: "making" }
  | { step: "loading"; got: number; total: number | null }
  | { step: "ready"; file: File }
  | { step: "failed"; why: string };

/** Can this browser hand these files to the system's share sheet? */
export const canShareFiles = (files: File[]) =>
  typeof navigator !== "undefined" && "canShare" in navigator && navigator.canShare({ files });

/** Is this a paper made on request (its PDF is drawn first), rather than a stored file? */
const made = (x: Outgoing) => x.download.startsWith("/pdf/");

/** Fetches one file, saying how far it got: the body is read piece by piece, its size taken from Content-Length when given. */
export async function fetchWithProgress(x: Outgoing, signal: AbortSignal, on: (s: FileStep) => void): Promise<File> {
  on({ step: "making" });
  const res = await fetch(x.download, { signal });
  if (!res.ok)
    throw new Error(
      res.status === 404
        ? "It is no longer there."
        : made(x)
          ? `The PDF could not be made (${res.status}).`
          : `It could not be downloaded (${res.status}).`,
    );
  const type = res.headers.get("content-type") ?? "application/pdf";
  const said = Number(res.headers.get("content-length"));
  // A compressed transfer's size is not the file's (the body read here is the file): then no size is said at all.
  const packed = !!res.headers.get("content-encoding") && res.headers.get("content-encoding") !== "identity";
  const total = Number.isFinite(said) && said > 0 && !packed ? said : null;
  if (!res.body) return new File([await res.blob()], x.name, { type });
  const reader = res.body.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let got = 0;
  on({ step: "loading", got, total });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value as Uint8Array<ArrayBuffer>);
    got += value.byteLength;
    // A size that the body outgrows is no size at all: say how much came, not a wrong share.
    on({ step: "loading", got, total: total && got <= total ? total : null });
  }
  return new File(parts, x.name, { type });
}

/** Why a file did not come, in words: the server's answer, or no connection. */
const whyNot = (e: unknown) =>
  e instanceof TypeError ? "No connection: check it and try again." : e instanceof Error ? e.message : "It could not be downloaded.";

/** The phone's share sheet refused the files themselves (Chrome's limits on how many and how large). */
const REFUSED = "It may be too many files, or too large. Download them, then attach them in the app you send them with.";

type Phase = "getting" | "opening" | "ready" | "failed" | "cannot";
interface Sheet {
  phase: Phase;
  steps: FileStep[];
  /** A line under the title for this moment ("Not shared: no app was chosen."). */
  note?: string;
}

/**
 * The share sheet's way in: `open()` fetches the files (shown in a window), then hands them to the phone's share
 * sheet; `node` is the window, rendered once by the caller. `onShared` runs once the files went to an app.
 */
export function useShareSheet({ items, message, onShared }: { items: Outgoing[]; message: string; onShared: () => void }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const stop = useRef<AbortController | null>(null);
  // What has come so far, for Try again (only what failed is fetched again) and for Share.
  const files = useRef<(File | null)[]>([]);
  // Leaving the page stops the download. Only a real leaving: React's dev check unmounts and mounts each new
  // component once more, which must not stop a share a ⋯ menu started on mount (ShareNow).
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const going = stop.current;
      setTimeout(() => {
        if (!alive.current) going?.abort();
      });
    };
  }, []);

  const update = (s: Partial<Sheet>) => setSheet((x) => x && { ...x, ...s });
  const close = () => {
    stop.current?.abort();
    stop.current = null;
    files.current = [];
    setSheet(null);
  };

  /** `tapped`: from the Share button (a fresh tap), not opened by itself after the download. */
  const share = async (tapped: boolean) => {
    const ready = files.current.filter((f): f is File => !!f);
    update({ phase: "opening", note: undefined });
    try {
      await navigator.share({ files: ready, text: message });
      files.current = [];
      setSheet(null);
      toast({
        message: ready.length === 1 ? `${ready[0]!.name} shared` : `${ready.length} files shared`,
        detail: "Finish sending it in the app you chose.",
      });
      onShared();
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      // The share sheet was closed without an app: still ready, to choose again or to close.
      if (name === "AbortError") return update({ phase: "ready", note: "Not shared: no app was chosen." });
      // Opened by itself: the tap that started it is too long ago for the phone (the PDF took a while), so one more
      // tap opens the sheet. From a fresh tap the phone refuses these files themselves (too many or too large).
      if (name === "NotAllowedError") return update(tapped ? { phase: "cannot", note: REFUSED } : { phase: "ready", note: undefined });
      // Anything else: the browser's own words, said as they are (a DOMException is not an Error everywhere).
      const words = e && typeof e === "object" && "message" in e && typeof e.message === "string" ? e.message : "";
      update({ phase: "failed", note: words ? `The browser said: ${words}` : "Nothing was shared. Try again." });
    }
  };

  const get = async () => {
    stop.current?.abort();
    const ctl = new AbortController();
    stop.current = ctl;
    const had = files.current;
    files.current = items.map((_, i) => had[i] ?? null);
    setSheet({ phase: "getting", steps: items.map((_, i) => (had[i] ? { step: "ready", file: had[i]! } : { step: "making" })) });
    const step = (i: number, s: FileStep) => {
      if (!ctl.signal.aborted) setSheet((x) => x && { ...x, steps: x.steps.map((y, j) => (j === i ? s : y)) });
    };
    await Promise.all(
      items.map(async (x, i) => {
        if (files.current[i]) return;
        try {
          const file = await fetchWithProgress(x, ctl.signal, (s) => step(i, s));
          files.current[i] = file;
          step(i, { step: "ready", file });
        } catch (e) {
          step(i, { step: "failed", why: whyNot(e) });
        }
      }),
    );
    // Stopped, or the window's page left while the last file came (its abort waits a tick): nothing opens.
    if (ctl.signal.aborted || !alive.current) return;
    const ready = files.current.filter((f): f is File => !!f);
    if (ready.length < items.length) return update({ phase: "failed", note: undefined });
    if (!canShareFiles(ready)) return update({ phase: "cannot", note: undefined });
    // Still within the tap that started it: the share sheet opens by itself. Otherwise Share waits for one more tap.
    if (navigator.userActivation?.isActive ?? true) return void share(false);
    update({ phase: "ready", note: undefined });
  };

  const open = () => {
    files.current = [];
    void get();
  };

  /** This browser cannot share files: they are saved here instead, to attach in the app. */
  const download = () => {
    for (const f of files.current) {
      if (!f) continue;
      const url = URL.createObjectURL(f);
      saveHref(url, f.name);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    close();
    toast({
      message: items.length === 1 ? `${items[0]!.name} downloaded` : `${items.length} files downloaded`,
      detail: "Attach it in the app you send it with.",
    });
  };

  const node = sheet && (
    <ShareWindow
      items={items}
      sheet={sheet}
      onShare={() => void share(true)}
      onRetry={() => void get()}
      onDownload={download}
      onClose={close}
    />
  );
  return { open, node };
}

/** The window: what is being fetched, each file's progress, and the one next step. */
function ShareWindow({
  items,
  sheet,
  onShare,
  onRetry,
  onDownload,
  onClose,
}: {
  items: Outgoing[];
  sheet: Sheet;
  onShare: () => void;
  onRetry: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => lockScroll(), []);
  // The phone's Back closes it (and stops the download), as it closes any window.
  useBackGuard(onClose, () => true);
  const { phase } = sheet;
  // Focus goes to the next step once there is one (Share, Try again, Download), so Enter does it.
  useEffect(() => {
    if (phase !== "getting" && phase !== "opening") next.current?.focus();
  }, [phase]);

  const one = items.length === 1;
  const failed = sheet.steps.filter((s) => s.step === "failed").length;
  const anyMade = items.some(made);
  const title = {
    getting: one ? "Getting it ready to share" : `Getting ${items.length} files ready to share`,
    opening: "Opening the share sheet…",
    ready: "Ready to share",
    failed: !failed
      ? "The share sheet did not open"
      : one || failed === items.length
        ? "Could not get it ready"
        : `${failed} of ${items.length} could not be got ready`,
    cannot: sheet.note === REFUSED ? "The phone would not share these" : "This browser cannot share files",
  }[phase];
  const line =
    sheet.note ??
    {
      getting: `${anyMade ? "The PDF is made, then downloaded" : "It downloads"} to this device. Then your share sheet opens: pick WhatsApp, WeChat, Mail…`,
      opening: "Pick the app to send it with.",
      ready: "Tap Share and pick the app to send it with.",
      failed: failed < items.length ? "Nothing was shared yet. Try again: what came already is kept." : "Nothing was shared. Try again.",
      cannot: "Download it, then attach it in the app you send it with.",
    }[phase];

  return (
    <BottomSheet
      title={title}
      // Said as it changes, so a screen reader hears each step.
      sub={<span aria-live="polite">{line}</span>}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {phase === "getting" ? "Stop" : "Cancel"}
          </Button>
          {(phase === "ready" || phase === "opening") && (
            <Button
              ref={next}
              type="button"
              variant="primary"
              onClick={onShare}
              disabled={phase === "opening"}
              aria-busy={phase === "opening"}
            >
              <Share2 aria-hidden /> {phase === "opening" ? "Opening…" : "Share"}
            </Button>
          )}
          {phase === "failed" && (
            <Button ref={next} type="button" variant="primary" onClick={failed ? onRetry : onShare}>
              <RotateCw aria-hidden /> Try again
            </Button>
          )}
          {phase === "cannot" && (
            <Button ref={next} type="button" variant="primary" onClick={onDownload}>
              <Download aria-hidden /> Download
            </Button>
          )}
        </>
      }
    >
      <ul className="flex flex-col gap-2 px-4 py-3">
        {items.map((x, i) => (
          <StepRow key={x.key} item={x} step={sheet.steps[i] ?? { step: "making" }} />
        ))}
      </ul>
    </BottomSheet>
  );
}

/** One file: being made, downloading (a bar that fills, or slides while its size is not known), ready, or not. */
function StepRow({ item, step }: { item: Outgoing; step: FileStep }) {
  const pct = step.step === "loading" && step.total ? Math.min(100, Math.round((step.got / step.total) * 100)) : null;
  const meta =
    step.step === "making" ? (
      made(item) ? (
        "Making the PDF…"
      ) : (
        "Starting the download…"
      )
    ) : step.step === "loading" ? (
      `Downloading · ${step.got ? fileSize(step.got) : "0 KB"}${step.total ? ` of ${fileSize(step.total)} · ${pct}%` : ""}`
    ) : step.step === "ready" ? (
      `Ready · ${fileSize(step.file.size)}`
    ) : (
      <span className="text-bad">{step.why}</span>
    );
  const tag =
    step.step === "ready" ? (
      <span className="grid size-6 place-items-center rounded-full bg-primary-solid text-white">
        <Check className="size-3.5" strokeWidth={3} aria-hidden />
        <span className="sr-only">Ready</span>
      </span>
    ) : step.step === "failed" ? (
      <span className="grid size-6 place-items-center rounded-full bg-bad-solid text-white">
        <X className="size-3.5" strokeWidth={3} aria-hidden />
        <span className="sr-only">Not ready</span>
      </span>
    ) : null;
  const going = step.step === "making" || step.step === "loading";
  return (
    <FileRow name={item.name} meta={meta} tag={tag}>
      {going && (
        <span
          role="progressbar"
          aria-label={`${item.name}: ${step.step === "making" ? "being made" : "downloading"}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
          className="block h-1 overflow-hidden rounded-full bg-line"
        >
          {pct !== null ? (
            <span className="block h-1 bg-primary-solid transition-[width]" style={{ width: `${pct}%` }} />
          ) : (
            <span
              className={cn(
                "block h-1 w-2/5 rounded-full bg-primary-solid",
                "motion-safe:animate-[busy-bar_1.2s_ease-in-out_infinite] motion-reduce:w-full motion-reduce:opacity-40",
              )}
            />
          )}
        </span>
      )}
    </FileRow>
  );
}
