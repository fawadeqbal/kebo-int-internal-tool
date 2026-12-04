"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LogOut, Plus, User, X } from "lucide-react";
import { Avatar, buttonClass, cn } from "@kebo/ui";
import { SegmentedChoice } from "@kebo/ui/client";
import { logoutAction } from "@/lib/auth-actions";
import { useFocusTrap } from "@/components/common/dialog";

/** Small dropdown: closes on outside click, Escape and navigation. */
export function Menu({ trigger, label, children, className }: { trigger: ReactNode; label: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
  }
  const button = useRef<HTMLButtonElement>(null);
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>("[role=menu] [role=menuitem]") ?? [])];
  useEffect(() => {
    if (!open) return;
    // Opened: its first item takes the focus, and the arrow keys move through it (review 24 Nov, X-27).
    ref.current?.querySelector<HTMLElement>("[role=menu] [role=menuitem]")?.focus({ preventScroll: true });
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      if (ref.current?.contains(document.activeElement)) button.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className="flex rounded-xl"
      >
        {trigger}
      </button>
      {open && (
        <div
          role="menu"
          className={cn(
            "absolute top-full right-0 z-50 mt-2 min-w-44 animate-in rounded-xl border border-line bg-surface p-1 shadow-pop",
            className,
          )}
          // Close after a choice, but not for a form button (removing the form before it submits cancels the submit: Sign out)
          // nor for a setting chosen in place (the look).
          onClick={(e) => !(e.target as HTMLElement).closest("form,[data-keep-open]") && setOpen(false)}
          onKeyDown={(e) => {
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
            const list = items();
            if (!list.length) return;
            e.preventDefault();
            const at = list.indexOf(document.activeElement as HTMLElement);
            const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
            list[next]!.focus();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export const menuItem =
  "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-sm text-text-2 hover:bg-surface-2 hover:text-text [&_svg]:size-4 [&_svg]:text-muted";

/* ------------------------------------------------------------------ Theme */

export type Mode = "light" | "dark" | "system";

export function applyTheme(mode: Mode) {
  const dark = mode === "dark" || (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

export const savedMode = (): Mode => {
  try {
    return (localStorage.getItem("theme") as Mode) || "system";
  } catch {
    // storage blocked: keep the default
    return "system";
  }
};

/** While the look is "Auto", the page follows the computer when it changes between light and dark. */
export function useFollowSystemLook() {
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => savedMode() === "system" && applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
}

/** The look: light, dark, or what the computer uses. Chosen in the account menu, kept in this browser. */
export function LookChoice() {
  const [mode, setMode] = useState<Mode>("system");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the saved choice once on mount
    setMode(savedMode());
  }, []);
  const choose = (m: Mode) => {
    try {
      localStorage.setItem("theme", m);
    } catch {
      // storage blocked: the choice lasts until the page is left
    }
    setMode(m);
    applyTheme(m);
  };
  const options: [Mode, string][] = [
    ["light", "Light"],
    ["dark", "Dark"],
    ["system", "Auto"],
  ];
  return (
    <div data-keep-open className="flex h-9 items-center justify-between gap-2 px-2 text-sm text-text-2">
      <span id="look-label">Look</span>
      <SegmentedChoice label="Look" value={mode} options={options.map(([value, label]) => ({ value, label }))} onChange={choose} />
    </div>
  );
}

/* ------------------------------------------------------------------ Account, New */

export function AccountMenu({ user, companyName }: { user: { name: string; email: string; role: string }; companyName: string }) {
  return (
    <Menu
      // Starts with what the button shows (name and role), so speech and screen readers find it by its words.
      label={`${user.name} ${user.role}, account menu`}
      className="w-64"
      trigger={
        <span className="flex items-center gap-2.5 rounded-xl lg:py-1 lg:pr-2 lg:pl-1 lg:hover:bg-surface-2">
          <Avatar name={user.name} size={34} className="font-bold" />
          <span className="hidden text-left leading-tight lg:block">
            <span className="block max-w-36 truncate text-md font-semibold text-text">{user.name}</span>{" "}
            <span className="block max-w-36 truncate text-xs text-muted">{user.role}</span>
          </span>
        </span>
      }
    >
      <div className="px-2 py-1.5 text-xs text-muted">
        <span className="block truncate text-sm font-medium text-text">{user.name}</span>
        <span className="block truncate">{user.email}</span>
        <span className="mt-1 block text-text-2">
          {user.role} · {companyName}
        </span>
      </div>
      <div className="-mx-1 my-1 h-px bg-line" />
      <Link href="/account" role="menuitem" className={menuItem}>
        <User aria-hidden />
        My account
      </Link>
      <LookChoice />
      <div className="-mx-1 my-1 h-px bg-line" />
      <form action={logoutAction}>
        <button type="submit" role="menuitem" className={menuItem}>
          <LogOut aria-hidden />
          Sign out
        </button>
      </form>
    </Menu>
  );
}

/** What can be made from anywhere: each opens the same window as its own page's button. */
export type NewItem = { href: string; label: string };

export function NewMenu({ items }: { items: NewItem[] }) {
  return (
    <Menu
      label="New"
      className="w-52"
      trigger={
        <span className={cn(buttonClass("secondary", "md"), "h-9 px-3")}>
          <Plus aria-hidden /> New
        </span>
      }
    >
      {items.map((it) => (
        <Link key={it.href} href={it.href} role="menuitem" className={menuItem}>
          {it.label}
        </Link>
      ))}
    </Menu>
  );
}

/* ------------------------------------------------------------------ The menu */

/** The company's logo, or its first letter on the green brand tile. */
export function Logo({ companyName, logo, size = 40 }: { companyName: string; logo?: string; size?: 32 | 40 }) {
  const box = size === 32 ? "size-8 rounded-lg" : "size-10 rounded-xl";
  return logo ? (
    // eslint-disable-next-line @next/next/no-img-element -- a small static logo
    <img src={logo} alt="" width={size} height={size} className={cn("shrink-0 object-contain", box)} />
  ) : (
    <span
      className={cn("grid shrink-0 place-items-center bg-primary-solid font-bold text-primary-fg before:content-[attr(data-letter)]", box, size === 32 ? "text-base" : "text-lg")}
      data-letter={(companyName.trim()[0] ?? "K").toUpperCase()}
      aria-hidden
    />
  );
}

/**
 * The whole menu over the page on a phone: a window like the others (review 24 Nov: focus stayed on the button, Tab
 * went on through the page behind, Esc did nothing). Focus goes to its title and stays inside; Esc closes it, and
 * focus goes back to the Menu button.
 */
export function PhoneMenu({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  useFocusTrap(box, true);
  return (
    <div className="no-print fixed inset-0 z-50 xl:hidden" data-layer>
      <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-hidden />
      <aside
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          onClose();
        }}
        className="outline-none absolute inset-y-0 left-0 flex w-80 max-w-[85vw] animate-slide-in flex-col border-r border-line bg-bg shadow-pop max-md:w-full max-md:max-w-none max-md:border-r-0"
      >
        <button className="absolute top-3 right-3 grid size-10 place-items-center rounded-full border border-line bg-surface text-text-2 hover:bg-surface-2" onClick={onClose} aria-label="Close menu">
          <X className="size-[18px]" />
        </button>
        {children}
      </aside>
    </div>
  );
}
