import { cn } from "./cn";

/**
 * The dim page behind a window, a sheet or a phone's menu, faded in: a tap on it closes what is open. Hidden
 * from screen readers and not a tab stop, because every layer over it has its own way out (Escape, ✕, Cancel).
 * Its parent places it: it fills the nearest positioned box (`fixed` in className for the whole screen).
 */
export function Scrim({ onClick, className }: { onClick?: () => void; className?: string }) {
  return <div aria-hidden className={cn("absolute inset-0 animate-in bg-black/40", className)} onClick={onClick} />;
}

/** The short bar at the top of a sheet that comes up from the bottom of a phone's screen. */
export function Grip({ className }: { className?: string }) {
  return <span aria-hidden className={cn("mx-auto mt-2 mb-1 block h-1 w-10 shrink-0 rounded-full bg-line-strong", className)} />;
}
