"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Banknote, Building, CalendarClock, ChartLine, ClipboardCheck, Contact, CreditCard, Factory, FileStack, FileText, Languages, Filter, Globe, History, KeyRound, LockKeyhole, Mail, MonitorSmartphone, Package, Receipt, ScrollText, Send, Target, Users, UserCog, Wallet, BellRing, BriefcaseBusiness, Building2, ChartColumn, ChevronRight, Inbox, Landmark, LayoutDashboard, LogOut, ShoppingCart, ShieldCheck, type LucideIcon, ArrowDownToLine, ArrowUpFromLine } from "lucide-react";
import { cn, Badge } from "@kebo/ui";
import { logoutAction } from "@/lib/auth-actions";
import { HOME_HREF, isSingle, moduleOf, moduleTotal, pageOf, type ModuleKey, type NavIcon, type NavModule, type NavPage } from "@/lib/nav";
import { PRODUCT_NAME } from "@/lib/product";
import { Logo } from "./nav-menus";

/** One line icon per page (the same family and weight as the groups'), so every item is found by its picture too. */
export const PAGE_ICONS: Record<string, LucideIcon> = {
  "/inquiries": Inbox,
  "/orders": Package,
  "/customers": Contact,
  "/follow-ups": CalendarClock,
  "/operations/purchase-orders": ClipboardCheck,
  "/suppliers": Factory,
  "/money/due": ArrowDownToLine,
  "/money/payables": ArrowUpFromLine,
  "/payments": CreditCard,
  "/finance/cash-book": Wallet,
  "/money/company-costs": Receipt,
  "/reports": LayoutDashboard,
  "/reports/profit": ChartLine,
  "/reports/cash": Banknote,
  "/reports/spending": Receipt,
  "/reports/customers": Users,
  "/reports/suppliers": Factory,
  "/reports/people": Target,
  "/reports/funnel": Filter,
  "/settings/company": Building,
  "/settings/address": Globe,
  "/settings/sales": FileText,
  "/settings/books": LockKeyhole,
  "/settings/papers": FileStack,
  "/settings/translations": Languages,
  "/settings/reminders": BellRing,
  "/settings/emails": Mail,
  "/settings/website-form": Send,
  "/users": UserCog,
  "/access/roles": KeyRound,
  "/access/sign-ins": History,
  "/access/sessions": MonitorSmartphone,
  "/settings/mail": Mail,
  "/audit": ScrollText,
};

/** A page's icon (none known: a plain dot-sized gap keeps the names in line). */
export function PageIcon({ href, className }: { href: string; className?: string }) {
  const Icon = PAGE_ICONS[href];
  return Icon ? <Icon className={cn("size-[15px] shrink-0", className)} strokeWidth={1.75} aria-hidden /> : <span className={cn("size-[15px] shrink-0", className)} aria-hidden />;
}

/** One line icon per group, drawn the same weight (lucide): what each is in an office, not a picture of money or a box. */
export const ICONS: Record<NavIcon, LucideIcon> = {
  home: LayoutDashboard,
  sales: BriefcaseBusiness,
  purchasing: ShoppingCart,
  money: Landmark,
  reports: ChartColumn,
  company: Building2,
  admin: ShieldCheck,
};

export const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/* ------------------------------------------------------------------ Popover menu */

/** A count on a page or a closed group: what waits for this person (payments to verify). */
export function Count({ n, label }: { n: number; label: string }) {
  return (
    <Badge size="sm" tone="warn" className="min-w-5 justify-center px-1.5 tabular" aria-label={`${n} ${label}`}>
      {n > 99 ? "99+" : n}
    </Badge>
  );
}

/** Each group's tile colour on a phone (a soft tint and its ink), so a group is found by its colour as well as its name. */
export const TILES: Record<NavIcon, string> = {
  home: "bg-surface-2 text-text-2",
  sales: "bg-primary-soft text-primary",
  purchasing: "bg-warn-soft text-warn",
  money: "bg-trust-soft text-trust",
  reports: "bg-info-soft text-info",
  company: "bg-surface-2 text-text-2",
  admin: "bg-surface-2 text-text-2",
};

/** The groups of everyday work, then the settings (their own heading). */
export const SETTINGS_GROUPS: ModuleKey[] = ["company", "admin"];

/**
 * A page under its group, on the group's thin guide line: the page you are on is green, with a short green
 * mark on the line beside it.
 */
export function PageLink({ page, active, big }: { page: NavPage; active: boolean; big?: boolean }) {
  return (
    <Link
      href={page.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex items-center gap-2.5 rounded-lg px-2.5 text-md text-text-2 transition-colors hover:bg-surface-2 hover:text-text",
        big ? "min-h-11" : "h-8",
        active &&
          "bg-primary-soft font-semibold text-primary before:absolute before:inset-y-1.5 before:-left-[11px] before:w-0.5 before:rounded-full before:bg-primary hover:bg-primary-soft hover:text-primary",
      )}
    >
      <PageIcon href={page.href} className={active ? "text-primary" : "text-muted"} />
      <span className="flex-1 truncate">{page.label}</span>
      {!!page.badge && <Count n={page.badge} label={page.badgeLabel ?? "unread"} />}
    </Link>
  );
}

/** A small heading over a part of the menu (Workspace, Settings). */
export function MenuLabel({ children, big }: { children: ReactNode; big?: boolean }) {
  return <li className={cn("px-2.5 pt-4 pb-1.5 text-2xs font-semibold tracking-[0.09em] text-muted uppercase first:pt-1", big && "px-1.5")}>{children}</li>;
}

/**
 * Home, then each group: a button that opens and closes its pages (aria-expanded). Two levels and no
 * more; the pages hang on a thin guide line. A closed group shows the total of what waits in it; the
 * group the current page is in has its icon in green. Workspace first, then Settings, each with its small
 * heading. On a phone (big) each part is a card with bigger rows and a coloured tile for each group.
 */
export function GroupTree({
  modules,
  pathname,
  activeHref,
  current,
  open,
  toggle,
  big,
}: {
  modules: NavModule[];
  pathname: string;
  activeHref: string | undefined;
  current: ModuleKey | undefined;
  open: Set<ModuleKey>;
  toggle: (key: ModuleKey) => void;
  big?: boolean;
}) {
  const id = useId();
  const home = isActive(pathname, HOME_HREF);
  const row = big ? "min-h-13 px-3" : "h-9 px-2.5";
  const icon = (key: NavIcon, Icon: LucideIcon, on: boolean) =>
    big ? (
      <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", TILES[key])}>
        <Icon className="size-[18px]" aria-hidden />
      </span>
    ) : (
      <Icon className={cn("size-[17px] shrink-0", on ? "text-primary" : "text-text-2")} aria-hidden />
    );
  const card = big ? "overflow-hidden rounded-2xl border border-line bg-surface [&>li+li]:border-t [&>li+li]:border-line" : "space-y-0.5";
  const group = (m: NavModule) => {
    const Icon = ICONS[m.icon];
    const isOpen = open.has(m.key);
    const total = moduleTotal(m);
    const listId = `${id}-${m.key}`;
    const on = m.key === current;
    // One page with the group's name: a link like Home, nothing to open.
    if (isSingle(m)) {
      return (
        <li key={m.key}>
          <Link
            href={m.pages[0]!.href}
            aria-current={on ? "page" : undefined}
            className={cn("flex items-center gap-2.5 rounded-lg text-md font-semibold text-text transition-colors hover:bg-surface-2", row, on && "bg-primary-soft text-primary hover:bg-primary-soft")}
          >
            {icon(m.icon, Icon, on)}
            <span className="flex-1 truncate">{m.title}</span>
            {total > 0 && <Count n={total} label="to look at" />}
          </Link>
        </li>
      );
    }
    return (
      <li key={m.key}>
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={listId}
          onClick={() => toggle(m.key)}
          className={cn("flex w-full items-center gap-2.5 rounded-lg text-left text-md text-text transition-colors hover:bg-surface-2", on || isOpen ? "font-bold" : "font-semibold", row, big && "rounded-none")}
        >
          {icon(m.icon, Icon, on || isOpen)}
          <span className="flex-1 truncate">{m.title}</span>
          {!isOpen && total > 0 && <Count n={total} label="to look at" />}
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted transition-transform", isOpen && "rotate-90")} aria-hidden />
        </button>
        {/* Closed: still in the page (hidden), so its addresses are there for the browser and the checks. The pages
            hang on one thin line under the group's icon. */}
        <ul id={listId} hidden={!isOpen} className={cn("space-y-0.5 border-l border-line pl-2.5", big ? "mt-0 mr-3 mb-2 ml-[27px]" : "mt-0.5 mb-1.5 ml-[18px]")}>
          {m.pages.map((p) => (
            <li key={p.href} className={cn(p.lineBefore && "relative mt-1.5 pt-1.5 before:absolute before:top-0 before:right-2 before:left-2.5 before:h-px before:bg-line")}>
              <PageLink page={p} active={p.href === activeHref} big={big} />
            </li>
          ))}
        </ul>
      </li>
    );
  };
  const work = modules.filter((m) => !SETTINGS_GROUPS.includes(m.key));
  const settings = modules.filter((m) => SETTINGS_GROUPS.includes(m.key));
  return (
    <ul className={cn(big && "space-y-1")}>
      <MenuLabel big={big}>Workspace</MenuLabel>
      <li>
        <ul className={card}>
          <li>
            <Link
              href={HOME_HREF}
              aria-current={home ? "page" : undefined}
              className={cn("flex items-center gap-2.5 rounded-lg text-md font-semibold text-text transition-colors hover:bg-surface-2", row, big && "rounded-none", home && "bg-primary-soft text-primary hover:bg-primary-soft")}
            >
              {icon("home", LayoutDashboard, home)}
              <span className="flex-1 truncate">Dashboard</span>
            </Link>
          </li>
          {work.map(group)}
        </ul>
      </li>
      {settings.length > 0 && (
        <>
          <MenuLabel big={big}>Settings</MenuLabel>
          <li>
            <ul className={card}>{settings.map(group)}</ul>
          </li>
        </>
      )}
    </ul>
  );
}

/** The open menu's contents: the logo, Home and the groups. The same on a desktop and over the page on a phone. */
export function MenuContent({
  modules,
  companyName,
  logo,
  open,
  toggle,
  big,
}: {
  modules: NavModule[];
  companyName: string;
  logo?: string;
  open: Set<ModuleKey>;
  toggle: (key: ModuleKey) => void;
  big?: boolean;
}) {
  const pathname = usePathname();
  const activeHref = pageOf(pathname, modules.flatMap((m) => m.pages))?.href;
  const tree = <GroupTree modules={modules} pathname={pathname} activeHref={activeHref} current={moduleOf(pathname, modules)} open={open} toggle={toggle} big={big} />;
  // On a phone: the whole screen, "Menu" as its title, the company on a card, the parts as cards, Sign out last.
  if (big)
    return (
      <>
        <div className="flex h-16 shrink-0 items-center px-4">
          <h2 data-autofocus="" tabIndex={-1} className="text-2xl font-bold tracking-tight text-text outline-none">
            Menu
          </h2>
        </div>
        <nav className="flex-1 scroll-y px-4 pb-8" aria-label="Main">
          <Link href={HOME_HREF} className="mb-3 flex items-center gap-3 rounded-2xl border border-line bg-surface p-3" aria-label={`${companyName}, ${PRODUCT_NAME}, home`}>
            <Logo companyName={companyName} logo={logo} size={40} />
            <span className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className="truncate text-lead font-semibold text-text">{companyName}</span>{" "}
              <span className="truncate text-sm text-text-2">{PRODUCT_NAME}</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
          </Link>
          {tree}
          <form action={logoutAction} className="mt-5">
            <button type="submit" className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-line bg-surface text-md font-semibold text-bad">
              <LogOut className="size-[18px]" aria-hidden />
              Sign out
            </button>
          </form>
        </nav>
      </>
    );
  return (
    <>
      <div className="flex h-16 shrink-0 items-center px-3">
        {/* The company's name first, as it is shown (the name read out starts with what is seen: WCAG 2.5.3). */}
        <Link href={HOME_HREF} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-line px-2 py-1.5 hover:bg-surface-2" aria-label={`${companyName}, ${PRODUCT_NAME}, home`}>
          <Logo companyName={companyName} logo={logo} size={32} />
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="truncate text-md font-semibold text-text">{companyName}</span>{" "}
            {/* The space keeps the two names apart in the link's text, so what is read out matches what is shown (WCAG 2.5.3). */}
            <span className="truncate text-xs text-muted">{PRODUCT_NAME}</span>
          </span>
        </Link>
      </div>
      <nav className="flex-1 scroll-y px-3 pt-1 pb-4" aria-label="Main">
        {tree}
      </nav>
    </>
  );
}

/**
 * One group in the folded menu: its icon. Hovering, focusing or clicking it shows the group's name
 * and its pages beside it; ↓, Enter or Space moves into them, ↑ ↓ Home End move, Esc closes (back on
 * the icon), Tab moves on to the next icon. The group the current page is in is marked.
 */
export function StripGroup({ m, current, activeHref }: { m: NavModule; current: boolean; activeHref: string | undefined }) {
  const Icon = ICONS[m.icon];
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const wrap = useRef<HTMLLIElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const focusAt = useRef<number | null>(null);
  // Focus put back on the icon by Esc does not open its pages again.
  const quiet = useRef(false);
  const menuId = useId();
  const total = moduleTotal(m);
  const pathname = usePathname();
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
  }

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    // Beside the icon, kept inside the window (a long group, Settings, moves up to fit).
    const height = 52 + m.pages.length * 36 + (m.pages.some((p) => p.lineBefore) ? 13 : 0);
    setPos({ top: Math.max(8, Math.min(r.top - 6, window.innerHeight - height - 8)), left: r.right + 10 });
  }, [m.pages]);
  const show = () => {
    window.clearTimeout(timer.current);
    place();
    setOpen(true);
  };
  const hide = (delay = 150) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(false), delay);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Esc closes it wherever focus is (hovered with the mouse, or in the pages: focus goes back to the icon).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      if (wrap.current?.contains(document.activeElement)) {
        quiet.current = true;
        btn.current?.focus();
      }
    };
    const onResize = () => setOpen(false);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
  // Into the pages once they are drawn.
  useEffect(() => {
    if (!open || focusAt.current === null) return;
    const list = items();
    const i = focusAt.current < 0 ? list.length - 1 : focusAt.current;
    list[i]?.focus();
    focusAt.current = null;
  }, [open]);
  const enter = (i: number) => {
    if (open) {
      const list = items();
      list[i < 0 ? list.length - 1 : i]?.focus();
    } else {
      focusAt.current = i;
      show();
    }
  };

  const onButtonKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      enter(0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      enter(-1);
    }
  };
  const onMenuKey = (e: React.KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      list[(i + list.length) % list.length]?.focus();
    };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if (e.key === "Tab") {
      // On to the next icon (or back to this one): the pages close.
      e.preventDefault();
      setOpen(false);
      if (e.shiftKey) {
        quiet.current = true;
        btn.current?.focus();
      } else {
        const all = [...(btn.current?.closest("nav")?.querySelectorAll<HTMLElement>("[data-strip-item]") ?? [])];
        const next = all[all.indexOf(btn.current!) + 1];
        (next ?? btn.current)?.focus();
      }
    }
  };

  return (
    <li
      ref={wrap}
      className="relative flex"
      onMouseEnter={show}
      onMouseLeave={() => hide()}
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node)) hide(0);
      }}
    >
      <button
        ref={btn}
        type="button"
        data-strip-item
        aria-label={`${m.title}${total ? `, ${total} to look at` : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onFocus={() => {
          if (quiet.current) quiet.current = false;
          else show();
        }}
        onClick={show}
        onKeyDown={onButtonKey}
        className={cn(
          "relative grid size-10 place-items-center rounded-lg text-text-2 transition-colors hover:bg-surface-2 hover:text-text",
          open && "bg-surface-2 text-text",
          current && "bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary",
        )}
      >
        <Icon className="size-[19px]" aria-hidden />
        {total > 0 && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-action-solid ring-2 ring-surface" aria-hidden />}
      </button>
      {open && pos && (
        <div className="fixed z-50 w-56 animate-in rounded-xl border border-line bg-surface p-1.5 shadow-pop" style={{ top: pos.top, left: pos.left }} onMouseEnter={show} onMouseLeave={() => hide()}>
          <p id={`${menuId}-t`} className="px-2.5 pt-1.5 pb-1.5 text-xs font-bold text-text-2">
            {m.title}
          </p>
          <ul ref={menu} id={menuId} role="menu" aria-labelledby={`${menuId}-t`} onKeyDown={onMenuKey}>
            {m.pages.map((p) => {
              const active = p.href === activeHref;
              return (
                <li key={p.href} role="none" className={cn(p.lineBefore && "mt-1.5 border-t border-line pt-1.5")}>
                  <Link
                    href={p.href}
                    role="menuitem"
                    tabIndex={-1}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-9 items-center justify-between gap-2 rounded-lg px-2.5 text-md text-text-2 hover:bg-surface-2 hover:text-text focus-visible:bg-surface-2",
                      active && "bg-primary-soft font-semibold text-primary hover:bg-primary-soft hover:text-primary",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <PageIcon href={p.href} className={active ? "text-primary" : "text-muted"} />
                      <span className="truncate">{p.label}</span>
                    </span>
                    {!!p.badge && <Count n={p.badge} label={p.badgeLabel ?? "unread"} />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </li>
  );
}

/** The folded menu: the logo, Home and one icon per group. */
export function Strip({ modules, companyName, logo }: { modules: NavModule[]; companyName: string; logo?: string }) {
  const pathname = usePathname();
  const activeHref = pageOf(pathname, modules.flatMap((m) => m.pages))?.href;
  const current = moduleOf(pathname, modules);
  const home = isActive(pathname, HOME_HREF);
  return (
    <>
      <div className="grid h-14 shrink-0 place-items-center">
        <Link href={HOME_HREF} className="rounded-lg" aria-label={`${PRODUCT_NAME}, ${companyName}, home`}>
          <Logo companyName={companyName} logo={logo} size={32} />
        </Link>
      </div>
      <nav aria-label="Main" className="flex-1 px-2.5 pt-1">
        <ul className="flex flex-col items-center gap-0.5">
          <li className="flex">
            <Link
              href={HOME_HREF}
              data-strip-item
              aria-label="Dashboard"
              title="Dashboard"
              aria-current={home ? "page" : undefined}
              className={cn(
                "grid size-10 place-items-center rounded-lg text-text-2 transition-colors hover:bg-surface-2 hover:text-text",
                home && "bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary",
              )}
            >
              <LayoutDashboard className="size-[19px]" aria-hidden />
            </Link>
          </li>
          {modules.map((m) => {
            if (!isSingle(m)) return <StripGroup key={m.key} m={m} current={m.key === current} activeHref={activeHref} />;
            const Icon = ICONS[m.icon];
            const on = m.key === current;
            return (
              <li key={m.key} className="flex">
                <Link
                  href={m.pages[0]!.href}
                  data-strip-item
                  aria-label={m.title}
                  title={m.title}
                  aria-current={on ? "page" : undefined}
                  className={cn(
                    "grid size-10 place-items-center rounded-lg text-text-2 transition-colors hover:bg-surface-2 hover:text-text",
                    on && "bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary",
                  )}
                >
                  <Icon className="size-[19px]" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}

/* ------------------------------------------------------------------ Shell */
