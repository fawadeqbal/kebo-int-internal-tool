"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useState, type ReactNode } from "react";
import { Bell, Building2, Inbox, LayoutDashboard, Menu as MenuIcon, PanelLeftClose, PanelLeftOpen, Plus, type LucideIcon } from "lucide-react";
import { buttonClass, cn, RULES, CountDot } from "@kebo/ui";
import { NavMemoryKeeper } from "@kebo/ui/client";
import { FOLD_COOKIE, HOME_HREF, moduleOf, OPEN_COOKIE, type ModuleKey, type NavModule } from "@/lib/nav";
import { PRODUCT_NAME } from "@/lib/product";
import { PhoneSearch, TopSearch } from "./global-search";
import { useFollowSystemLook, AccountMenu, type NewItem, NewMenu, Logo, PhoneMenu } from "./nav-menus";
import { isActive, MenuContent, Strip } from "./nav-tree";
export { type NewItem } from "./nav-menus";

export type { NavModule, NavPage } from "@/lib/nav";

function writeCookie(name: string, value: string) {
  try {
    document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    // cookies blocked: the menu just isn't remembered
  }
}

/** From this width the menu can be open beside the page; below it, it is the strip of icons. */
const WIDE = "(min-width: 1280px)";
/*
 * Until the person chooses, the menu is open beside the page only from 1440 px: on a 1280–1439 px laptop the strip
 * leaves the page 188 px more, so a record's tables fit beside its panel (e2e 24 Nov: at 1280 the last column of
 * prices, plans, packing and payments was cut off). Opening or folding it with its button is remembered and wins.
 * Arbitrary breakpoints sort before the named ones, so "under 1440" is written max-[1439.98px], never md:flex with
 * min-[1440px]:hidden after it (that left the strip showing beside the open menu).
 */

/**
 * The frame around every signed-in screen. Desktop: the menu down the left (Home and the groups with
 * their pages: two levels), which folds to a strip of icons, and one row above the page (search, New,
 * alerts, the account). The fold is remembered; on a screen under 1280 px the menu is the strip and
 * its button opens the whole menu over the page. Phone: the row at the top, the menu over the page,
 * and a bottom bar with the main action in the middle.
 */
export function AppShell({
  modules,
  companyName,
  user,
  unread = 0,
  canCreate = false,
  newItems = [],
  logo,
  initialOpen = [],
  initialFold = null,
  children,
}: {
  /** The groups and pages this person may open (the layout leaves out the rest). */
  modules: NavModule[];
  companyName: string;
  /** The company's logo (none: its initial). */
  logo?: string;
  user: { name: string; email: string; role: string };
  unread?: number;
  canCreate?: boolean;
  /** What "New" offers this person (none: no New button). */
  newItems?: NewItem[];
  /** The groups left open (their cookie). */
  initialOpen?: ModuleKey[];
  /** The menu left folded (true) or open (false); null: never chosen. */
  initialFold?: boolean | null;
  children: ReactNode;
}) {
  useFollowSystemLook();
  const [drawer, setDrawer] = useState(false);
  const [fold, setFold] = useState(initialFold);
  const pathname = usePathname();
  const current = moduleOf(pathname, modules);
  // The groups the person opened (remembered in a cookie); the current page's group opens by itself on top,
  // unless they closed it on this page.
  const [opened, setOpened] = useState<Set<ModuleKey>>(() => new Set(initialOpen));
  const [shut, setShut] = useState(false);
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setDrawer(false);
    setShut(false);
  }
  const open = new Set(opened);
  if (current && !shut) open.add(current);
  const toggle = (key: ModuleKey) => {
    const next = new Set(opened);
    if (open.has(key)) {
      next.delete(key);
      if (key === current) setShut(true);
    } else {
      next.add(key);
      if (key === current) setShut(false);
    }
    setOpened(next);
    writeCookie(OPEN_COOKIE, [...next].join("."));
  };
  const folded = fold === true;
  /** Never chosen: open from 1440 px, the strip under it. */
  const auto = fold === null;
  // On a wide screen the button folds and opens the menu beside the page; on a smaller one it opens it over the page.
  const choose = (toFold: boolean) => {
    if (!window.matchMedia(WIDE).matches) return setDrawer(true);
    setFold(toFold);
    writeCookie(FOLD_COOKIE, toFold ? "1" : "0");
  };
  /** The button beside the logo: it opens a menu shown as the strip, and folds one shown open. */
  const foldButton = (shownFolded: boolean, className: string) => (
    <button type="button" className={cn(buttonClass("ghost", "icon"), className)} onClick={() => choose(!shownFolded)} aria-label={shownFolded ? "Open the menu" : "Fold the menu"} aria-pressed={shownFolded}>
      {shownFolded ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
    </button>
  );

  const tab = (href: string, label: string, Icon: LucideIcon, badge?: number) => {
    const active = isActive(pathname, href);
    return (
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        className={cn("relative flex flex-1 flex-col items-center justify-center gap-0.5 text-2xs", active ? "font-semibold text-primary" : "text-muted")}
      >
        {/* The tab you are on: its icon on a soft green pill. */}
        <span className={cn("grid h-7 w-11 place-items-center rounded-full", active && "bg-primary-soft")}>
          <Icon className="size-[21px]" strokeWidth={active ? 2 : 1.75} aria-hidden />
        </span>
        {label}
        {!!badge && <CountDot n={badge} className="absolute top-1 left-1/2 ml-2" aria-label={`${badge} unread`} />}
      </Link>
    );
  };

  return (
    // data-menu: lists read it to know how much width the page has (DataTable, globals.css "fits" and "roomy").
    <div className="group/shell min-h-dvh md:flex" data-shell="" data-menu={folded ? "folded" : auto ? "auto" : "open"}>
      {/* Where you have been in this tab: Back returns to a list as you left it. */}
      <Suspense fallback={null}>
        <NavMemoryKeeper />
      </Suspense>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:shadow-pop"
      >
        Skip to content
      </a>

      {/* Desktop: the menu beside the page (from 1440 px until chosen, from 1280 px when opened, never when folded) */}
      <aside
        aria-label="Menu"
        className={cn("no-print sticky top-0 h-dvh w-[248px] shrink-0 flex-col border-r border-line bg-surface", folded ? "hidden" : auto ? "hidden min-[1440px]:flex" : "hidden xl:flex")}
      >
        <MenuContent modules={modules} companyName={companyName} logo={logo} open={open} toggle={toggle} />
      </aside>
      {/* Desktop: the menu folded to a strip of icons (always under 1280 px; under 1440 px until chosen) */}
      <aside
        aria-label="Menu, folded"
        className={cn("no-print sticky top-0 h-dvh w-[60px] shrink-0 flex-col border-r border-line bg-surface", folded ? "hidden md:flex" : auto ? "hidden md:max-[1439.98px]:flex" : "hidden md:flex xl:hidden")}
      >
        <Strip modules={modules} companyName={companyName} logo={logo} />
      </aside>

      {/* Phone and small screens: the whole menu over the page, rows easy to tap */}
      {drawer && (
        <PhoneMenu onClose={() => setDrawer(false)}>
          <MenuContent modules={modules} companyName={companyName} logo={logo} open={open} toggle={toggle} big />
        </PhoneMenu>
      )}

      <div className="min-w-0 flex-1">
        {/* On a phone a record's own top bar (← and its name) takes this one's place (globals.css). */}
        <header data-shell-top="" className="no-print sticky top-0 z-30 border-b border-line bg-surface">
          <div className={cn(RULES.page.width, RULES.page.sides, "flex h-14 items-center gap-2 md:pl-3")}>
            <button type="button" className={cn(buttonClass("ghost", "icon"), "-ml-2 md:hidden")} onClick={() => setDrawer(true)} aria-label="Open menu" aria-expanded={drawer}>
              <MenuIcon aria-hidden />
            </button>
            {/* On a phone a top page's own name takes this one's place (PageHeader's data-page-title, globals.css). */}
            <Link data-shell-logo="" href={HOME_HREF} className="flex min-w-0 shrink-0 items-center gap-2.5 rounded-lg md:hidden" aria-label={`${PRODUCT_NAME}, ${companyName}, home`}>
              <Logo companyName={companyName} logo={logo} size={32} />
              <span className="text-lead font-bold tracking-tight text-text max-[380px]:hidden">{PRODUCT_NAME}</span>
            </Link>
            {/* Under 1280 px the menu is the strip: the button opens the whole menu over the page. */}
            <button type="button" className={cn(buttonClass("ghost", "icon"), "hidden md:inline-flex xl:hidden")} onClick={() => setDrawer(true)} aria-label="Open the menu" aria-expanded={drawer}>
              <PanelLeftOpen aria-hidden />
            </button>
            {auto ? (
              <>
                {foldButton(true, "hidden xl:max-[1439.98px]:inline-flex")}
                {foldButton(false, "hidden min-[1440px]:inline-flex")}
              </>
            ) : (
              foldButton(folded, "hidden xl:inline-flex")
            )}
            <TopSearch />
            <div className="ml-auto flex items-center gap-1.5">
              <PhoneSearch />
              {newItems.length > 0 && (
                <span className="hidden md:block">
                  <NewMenu items={newItems} />
                </span>
              )}
              <Link href="/notifications" className={cn(buttonClass("ghost", "icon"), "relative")}>
                <Bell aria-hidden />
                <span className="sr-only">{unread ? `Alerts, ${unread} unread` : "Alerts"}</span>
                {!!unread && (
                  <CountDot n={unread} className="absolute top-0.5 right-0" aria-hidden />
                )}
              </Link>
              <AccountMenu user={user} companyName={companyName} />
            </div>
          </div>
        </header>

        <main id="main" className={cn(RULES.page.frame, "pb-28 md:pb-10")}>
          {children}
          <p className="no-print pt-2 text-xs text-muted">
            © {new Date().getFullYear()} {PRODUCT_NAME} · {companyName}
          </p>
        </main>
      </div>

      {/* Phone: bottom tab bar, thumb-reachable, with the main action in the middle. On a record's page with a next
          step, that step's button takes its place (PageHeader's data-record-dock, globals.css). */}
      <nav
        data-quick-nav=""
        aria-label="Quick"
        className="no-print fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+12px)] z-30 flex h-16 items-stretch rounded-[22px] border border-line bg-surface/95 px-1.5 shadow-pop backdrop-blur md:hidden"
      >
        {tab(HOME_HREF, "Dashboard", LayoutDashboard)}
        {tab("/inquiries", "Inquiries", Inbox)}
        {canCreate ? (
          <div data-quick-fab="" className="flex flex-1 items-center justify-center">
            <Link href="/inquiries?panel=new-inquiry" aria-label="New inquiry" className="grid size-[50px] place-items-center rounded-2xl bg-primary-solid text-primary-fg shadow-pop active:scale-95">
              <Plus className="size-6" strokeWidth={2.25} aria-hidden />
            </Link>
          </div>
        ) : (
          tab("/customers", "Customers", Building2)
        )}
        {tab("/notifications", "Alerts", Bell, unread)}
        <button type="button" onClick={() => setDrawer(true)} aria-expanded={drawer} className="flex flex-1 flex-col items-center justify-center gap-0.5 text-2xs text-muted">
          <span className="grid h-7 w-11 place-items-center rounded-full">
            <MenuIcon className="size-[21px]" strokeWidth={1.75} aria-hidden />
          </span>
          Menu
        </button>
      </nav>
    </div>
  );
}
