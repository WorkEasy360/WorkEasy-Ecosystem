"use client";

import { Suspense, createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Logo } from "@/components/brand/Logo";
import { Icon } from "@/components/sidebar/icons";
import { publicApi, type PublicStorePage, type SiteSettings } from "@/lib/api/public";
import { storeHostApi } from "@/lib/api/storeHost";
import { categoryIcon, StoreIcon } from "@/features/storefront/storeIcons";
import { orgAccountApi, type OrgNotification } from "@/lib/api/orgAccount";
import { usePortals } from "@/lib/portalContext";
import { StoreAccountProvider, useMyAccount, useStoreAccount } from "./account";
import { ProductAccessProvider } from "./productAccess";
import { POLICIES, myAccountLinks, partnerPaths, storePaths } from "./links";
import styles from "./Store.module.css";

/**
 * The Digital Store's frame (ADR-065, the owner's two reference images): a white
 * header with the WorkEasy360 logo and its "Store" badge, the four menus -
 * Products, Recharge, Partners, Help - the product search, and either Sign In /
 * Get Started or the buyer's bell and account menu (organization, My Account's
 * six User Admin pages, Sign out); a mobile menu with the same four entries; and
 * a footer of Products, Support, Partners, Legal and the company.
 *
 * Checkout is a step, never a menu, and there is no cart: one product, one plan
 * and one organization per order. Every menu entry is a link only - the pages
 * behind them, and the server behind those, decide what anyone may see or buy.
 */

/** The Store's public catalog for the menus and the footer - loaded once per page. */
export function useStoreCatalog(): PublicStorePage | null {
  return useLoadedCatalog().page;
}

interface LoadedCatalog {
  page: PublicStorePage | null;
  /** The last load failed (the page shows an error with Retry). */
  failed: boolean;
  retry: () => void;
}

function useLoadedCatalog(): LoadedCatalog {
  const [page, setPage] = useState<PublicStorePage | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    publicApi.store({}).then(
      (p) => {
        if (!live) return;
        setPage(p);
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  return useMemo(() => ({ page, failed, retry }), [page, failed, retry]);
}

export function useSite(): SiteSettings | null {
  const [site, setSite] = useState<SiteSettings | null>(null);
  useEffect(() => {
    let live = true;
    publicApi.site().then(
      (s) => live && setSite(s),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return site;
}

/** The partner portal's address for a path (its own host in production). */
export function usePartnerHref(): (path: string) => string {
  const origins = usePortals();
  return (path: string) => (origins ? `${origins.partner}${path}` : path);
}

function useOutside(open: boolean, close: () => void, wrap: React.RefObject<HTMLElement | null>, button?: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        button?.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open, close, wrap, button]);
}

type MenuItem = { href: string; label: string; hint?: string; icon?: string; glyph?: ReactNode; external?: boolean };

interface MenuDef {
  key: string;
  label: string;
  prefix: string;
  items: MenuItem[];
  /** A full-width tile above the items ("All products · 7 products"). */
  lead?: MenuItem;
  /** A button under the items ("Browse all products"). */
  footer?: MenuItem;
}

/** A menu with this many entries or more is laid out in two columns. */
const TWO_COLUMNS = 4;

/** Arrow keys, Home and End move between a menu's entries (WAI-ARIA disclosure
 * navigation); Tab still leaves the menu as usual. */
function moveFocus(container: HTMLElement | null, key: string): boolean {
  if (!container) return false;
  const items = Array.from(container.querySelectorAll<HTMLElement>("[data-menu-item]"));
  if (items.length === 0) return false;
  const at = items.indexOf(document.activeElement as HTMLElement);
  let next = at;
  if (key === "ArrowDown" || key === "ArrowRight") next = at < 0 ? 0 : (at + 1) % items.length;
  else if (key === "ArrowUp" || key === "ArrowLeft") next = at <= 0 ? items.length - 1 : at - 1;
  else if (key === "Home") next = 0;
  else if (key === "End") next = items.length - 1;
  else return false;
  items[next]?.focus();
  return true;
}

function MenuEntry({ item, className, onDone }: { item: MenuItem; className: string; onDone: () => void }) {
  const body = (
    <>
      {(item.glyph || item.icon) && (
        <span className={styles.tileIcon} aria-hidden="true">
          {item.glyph ?? <Icon name={item.icon as string} size={20} />}
        </span>
      )}
      <span className={styles.menuText}>
        <span>{item.label}</span>
        {item.hint && <span className={styles.menuHint}>{item.hint}</span>}
      </span>
    </>
  );
  return item.external ? (
    <a href={item.href} className={className} onClick={onDone} data-menu-item="">
      {body}
    </a>
  ) : (
    <Link href={item.href} className={className} onClick={onDone} data-menu-item="">
      {body}
    </Link>
  );
}

/** One header menu (2026-12-03, the owner's brief): a panel of button-like tiles -
 * the whole tile is the target, an icon in a tinted square, a title and a hint -
 * in two columns once it has four entries or more, with an optional full-width
 * lead tile and a "Browse all" button. Closes on Esc and an outside click; arrow
 * keys move between tiles. */
function NavMenu({ menu, active }: { menu: MenuDef; active: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const focusFirst = useRef(false);
  const close = useCallback(() => setOpen(false), []);
  useOutside(open, close, wrap, button);
  useEffect(() => {
    if (open && focusFirst.current) {
      focusFirst.current = false;
      moveFocus(panel.current, "Home");
    }
  }, [open]);
  const grid = menu.items.length >= TWO_COLUMNS;
  return (
    <div className={styles.menuWrap} ref={wrap}>
      <button
        ref={button}
        type="button"
        className={`${styles.navButton} ${active ? styles.navActive : ""}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            focusFirst.current = true;
            if (open) moveFocus(panel.current, "Home");
            else setOpen(true);
          }
        }}
      >
        {menu.label}
        <Icon name="chevronDown" size={16} className={styles.caret} />
      </button>
      {open && (
        <div
          id={id}
          ref={panel}
          className={`${styles.menu} ${styles.menuPanel} ${grid ? styles.menuGrid : ""}`}
          onKeyDown={(e) => {
            if (moveFocus(panel.current, e.key)) e.preventDefault();
          }}
        >
          {menu.lead && <MenuEntry item={menu.lead} className={`${styles.menuTile} ${styles.menuLead}`} onDone={close} />}
          <ul className={styles.menuTiles}>
            {menu.items.map((item) => (
              <li key={item.href + item.label}>
                <MenuEntry item={item} className={styles.menuTile} onDone={close} />
              </li>
            ))}
          </ul>
          {menu.footer && (
            <div className={styles.menuFooter}>
              <Link href={menu.footer.href} className={`${styles.ghostButton}`} onClick={close} data-menu-item="">
                {menu.footer.label} <Icon name="arrowRight" size={16} />
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The four menus, from the public catalog where they list products. */
export function useMenus(page: PublicStorePage | null): MenuDef[] {
  const partner = usePartnerHref();
  const categories = (page?.facets.categories ?? []).filter((c) => c.count > 0);
  const soon = (page?.facets.statuses ?? []).find((s) => s.value === "coming_soon" && s.count > 0);
  return [
    {
      key: "products",
      label: "Products",
      prefix: "/store/product",
      lead: { href: storePaths.products, label: "All products", hint: page ? `${page.total} product${page.total === 1 ? "" : "s"}` : undefined, icon: "apps" },
      footer: { href: storePaths.products, label: "Browse all products" },
      items: [
        ...categories.map((c) => ({
          href: `${storePaths.products}?category=${encodeURIComponent(c.value)}`,
          label: c.label,
          hint: `${c.count} product${c.count === 1 ? "" : "s"}`,
          glyph: <StoreIcon name={categoryIcon(c.label)} size={20} />,
        })),
        ...(soon ? [{ href: `${storePaths.products}?status=coming_soon`, label: "Coming soon", hint: `${soon.count}`, icon: "clock" }] : []),
      ],
    },
    {
      key: "recharge",
      label: "Recharge",
      prefix: storePaths.recharge,
      items: [
        { href: `${storePaths.recharge}#platform`, label: "Platform Wallet", hint: "Money for subscriptions", icon: "wallet" },
        { href: `${storePaths.recharge}#ai-credits`, label: "AI Credits", hint: "Credit packs for AI features", icon: "sparkles" },
        { href: `${storePaths.recharge}#consumption`, label: "Consumption Wallet", hint: "Messaging, API and webhooks", icon: "coins" },
      ],
    },
    {
      key: "partners",
      label: "Partners",
      prefix: storePaths.partners,
      items: [
        { href: storePaths.partners, label: "Become a Partner", hint: "Affiliate and Reseller programmes", icon: "handshake" },
        { href: `${storePaths.partners}#affiliate`, label: "Affiliate programme", icon: "megaphone" },
        { href: `${storePaths.partners}#reseller`, label: "Reseller programme", icon: "store" },
        { href: partner(partnerPaths.signIn), label: "Partner sign in", hint: "Existing partners", icon: "login", external: true },
      ],
    },
    {
      key: "help",
      label: "Help",
      prefix: "/store/help",
      items: [
        { href: storePaths.help, label: "Purchase help & FAQs", icon: "help" },
        { href: `${storePaths.help}#contact`, label: "Contact support", icon: "headset" },
        { href: `${storePaths.help}#policies`, label: "Policies", icon: "book" },
      ],
    },
  ];
}

function HeaderSearch({ onDone, shortcut = false }: { onDone?: () => void; shortcut?: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const [text, setText] = useState(params.get("q") ?? "");
  const id = useId();
  const input = useRef<HTMLInputElement | null>(null);
  // Ctrl K (Cmd K on a Mac) jumps to the search, as in the User Admin console.
  useEffect(() => {
    if (!shortcut) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcut]);
  return (
    <form
      role="search"
      className={styles.search}
      onSubmit={(e) => {
        e.preventDefault();
        const q = text.trim();
        router.push(q ? `${storePaths.products}?q=${encodeURIComponent(q)}` : storePaths.products);
        onDone?.();
      }}
    >
      <label htmlFor={id} className="w360-visually-hidden">
        Search products and features
      </label>
      <Icon name="search" size={18} className={styles.searchIcon} />
      <input
        ref={input}
        id={id}
        className={styles.searchInput}
        type="search"
        placeholder="Search products, features…"
        maxLength={100}
        value={text}
        aria-keyshortcuts={shortcut ? "Control+K Meta+K" : undefined}
        onChange={(e) => setText(e.target.value)}
      />
      {shortcut && (
        <kbd className={styles.searchKbd} aria-hidden="true">
          Ctrl K
        </kbd>
      )}
    </form>
  );
}

function initials(name: string | undefined, email: string | undefined): string {
  const words = (name || email || "?").split(/[\s@.]+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

/** The bell: the organization's own alerts (renewals, payments, setup, low
 * balances), each opening its User Admin page. Read only. */
function Bell() {
  const account = useStoreAccount();
  const myAccount = useMyAccount();
  const slug = account.organization?.slug ?? null;
  const [items, setItems] = useState<OrgNotification[]>([]);
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement | null>(null);
  useOutside(open, () => setOpen(false), wrap);
  useEffect(() => {
    if (!slug) return;
    let live = true;
    orgAccountApi.notifications(slug).then(
      (r) => live && setItems(r.items),
      () => live && setItems([]),
    );
    return () => {
      live = false;
    };
  }, [slug]);
  if (!slug) return null;
  const count = items.length;
  return (
    <div className={styles.menuWrap} ref={wrap}>
      <button
        type="button"
        className={styles.iconButton}
        aria-expanded={open}
        aria-controls={id}
        aria-label={count ? `Notifications: ${count}` : "Notifications"}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="bell" size={22} />
        {count > 0 && (
          <span className={styles.dot} aria-hidden="true">
            {count > 9 ? "9+" : count}
          </span>
        )}
      </button>
      {open && (
        <div id={id} className={`${styles.menu} ${styles.menuEnd} ${styles.menuWide}`}>
          <p className={styles.menuTitle}>Notifications</p>
          {count === 0 ? (
            <p className={styles.menuEmpty}>Nothing needs your attention.</p>
          ) : (
            <ul className={styles.plainList}>
              {items.slice(0, 6).map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    className={styles.menuItem}
                    onClick={() => void myAccount.open(`/o/${encodeURIComponent(slug)}/${n.href.replace(/^\/+/, "")}`)}
                  >
                    <span className={styles.menuText}>
                      <span>{n.title}</span>
                      {n.detail && <span className={styles.menuHint}>{n.detail}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function AccountMenu() {
  const account = useStoreAccount();
  const myAccount = useMyAccount();
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  useOutside(open, () => setOpen(false), wrap, button);
  const session = account.session;
  const org = account.organization;
  const links = myAccountLinks(org?.slug ?? null);
  return (
    <div className={styles.menuWrap} ref={wrap}>
      <button
        ref={button}
        type="button"
        className={styles.avatarButton}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
      >
        {/* The name is the initials shown plus whose account (WCAG 2.5.3: the
            visible label is part of the accessible one). */}
        <span className={styles.avatar}>{initials(session?.name, session?.email)}</span>
        <span className="w360-visually-hidden">Account menu for {session?.name || session?.email || "you"}</span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <div id={id} className={`${styles.menu} ${styles.menuEnd} ${styles.menuWide}`}>
          <div className={styles.who}>
            <strong>{session?.name || "Your account"}</strong>
            <span>{session?.email}</span>
          </div>
          {account.organizations.length > 1 ? (
            <label className={styles.orgPick}>
              <span>Organization</span>
              <select className="w360-input" value={org?.slug ?? ""} onChange={(e) => account.chooseOrganization(e.target.value)}>
                {account.organizations.map((o) => (
                  <option key={o.slug} value={o.slug}>
                    {o.display_name}
                  </option>
                ))}
              </select>
            </label>
          ) : org ? (
            <p className={styles.orgOne}>
              <Icon name="building" size={16} /> {org.display_name}
            </p>
          ) : null}
          <p className={styles.menuTitle}>My Account</p>
          <ul className={styles.plainList}>
            {links.map((l) => (
              <li key={l.key}>
                <button type="button" className={styles.menuItem} onClick={() => void myAccount.open(l.path)}>
                  <Icon name={l.icon} size={18} className={styles.menuIcon} />
                  <span className={styles.menuText}>
                    <span>{l.label}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className={`${styles.menuItem} ${styles.signOut}`} onClick={() => void account.signOut()}>
            <Icon name="logout" size={18} className={styles.menuIcon} />
            <span className={styles.menuText}>
              <span>Sign out</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/** Sign in returns to the page the visitor was on. */
function useSignInHref(): string {
  const pathname = usePathname() ?? storePaths.home;
  const here = pathname === "/" ? storePaths.home : pathname;
  return `/login?next=${encodeURIComponent(here)}`;
}

function HeaderActions() {
  const account = useStoreAccount();
  const myAccount = useMyAccount();
  const signIn = useSignInHref();
  if (account.status === "loading") return <div className={styles.actions} aria-hidden="true" />;
  if (account.status === "signed_in") {
    return (
      <div className={styles.actions}>
        <Bell />
        <button type="button" className={styles.myAccount} onClick={() => void myAccount.open(myAccountLinks(account.organization?.slug ?? null)[0].path)}>
          <Icon name="user" size={18} />
          My Account
        </button>
        <AccountMenu />
      </div>
    );
  }
  return (
    <div className={styles.actions}>
      <Link href={signIn} className={styles.signIn}>
        Sign In
      </Link>
      <Link href="/signup?next=%2Fstore" className={styles.getStarted}>
        Get Started
      </Link>
    </div>
  );
}

function MobileMenu({ menus, onClose }: { menus: ReturnType<typeof useMenus>; onClose: () => void }) {
  const account = useStoreAccount();
  const myAccount = useMyAccount();
  const signIn = useSignInHref();
  return (
    <div className={styles.mobilePanel} id="store-mobile-menu">
      <Suspense fallback={null}>
        <HeaderSearch onDone={onClose} />
      </Suspense>
      <nav aria-label="Store">
        {menus.map((m) => (
          <details key={m.key} className={styles.mobileGroup}>
            <summary>{m.label}</summary>
            <ul>
              {[...(m.lead ? [m.lead] : []), ...m.items].map((item) => (
                <li key={item.href + item.label}>
                  {item.external ? (
                    <a href={item.href} onClick={onClose}>
                      {item.label}
                    </a>
                  ) : (
                    <Link href={item.href} onClick={onClose}>
                      {item.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </nav>
      <div className={styles.mobileActions}>
        {account.status === "signed_in" ? (
          <>
            <button type="button" className={styles.getStarted} onClick={() => void myAccount.open(myAccountLinks(account.organization?.slug ?? null)[0].path)}>
              My Account
            </button>
            <button type="button" className={styles.signIn} onClick={() => void account.signOut()}>
              Sign out
            </button>
          </>
        ) : (
          <>
            <Link href={signIn} className={styles.signIn} onClick={onClose}>
              Sign In
            </Link>
            <Link href="/signup?next=%2Fstore" className={styles.getStarted} onClick={onClose}>
              Get Started
            </Link>
          </>
        )}
      </div>
    </div>
  );
}

function StoreHeaderBar({ page }: { page: PublicStorePage | null }) {
  const pathname = usePathname() ?? "";
  const menus = useMenus(page);
  const [mobile, setMobile] = useState(false);
  const [seen, setSeen] = useState(pathname);
  if (seen !== pathname) {
    setSeen(pathname);
    setMobile(false);
  }
  return (
    <header className={styles.header}>
      <div className={styles.headerInner}>
        <Link href={storePaths.home} className={styles.brand} aria-label="WorkEasy360 Store home">
          <Logo compact />
          <span className={styles.storeBadge}>Store</span>
        </Link>
        <nav className={styles.nav} aria-label="Store">
          {menus.map((m) => (
            <NavMenu key={m.key} menu={m} active={pathname.startsWith(m.prefix)} />
          ))}
        </nav>
        <div className={styles.searchSlot}>
          <Suspense fallback={<div className={styles.search} />}>
            <HeaderSearch shortcut />
          </Suspense>
        </div>
        <HeaderActions />
        <button
          type="button"
          className={styles.mobileToggle}
          aria-expanded={mobile}
          aria-controls="store-mobile-menu"
          aria-label={mobile ? "Close menu" : "Open menu"}
          onClick={() => setMobile((v) => !v)}
        >
          <Icon name={mobile ? "x" : "menu"} size={24} />
        </button>
      </div>
      {mobile && <MobileMenu menus={menus} onClose={() => setMobile(false)} />}
    </header>
  );
}

type Social = "linkedin" | "x" | "facebook" | "instagram" | "youtube";

/** The social networks the footer links to, in this order, each with its own
 * small line mark (the Store's stroke style - not the networks' artwork). */
const SOCIALS: { key: Social; label: string; mark: ReactNode }[] = [
  {
    key: "linkedin",
    label: "LinkedIn",
    mark: <path d="M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm3 6v7m0-10v.01M12 17v-4a2 2 0 0 1 4 0v4m-4-7v7" />,
  },
  { key: "x", label: "X", mark: <path d="M5 4l14 16M19 4 5 20" /> },
  { key: "facebook", label: "Facebook", mark: <path d="M15 3h-2.5A3.5 3.5 0 0 0 9 6.5V10H7v4h2v7h4v-7h2.5l.5-4h-3V7a1 1 0 0 1 1-1h2V3Z" /> },
  {
    key: "instagram",
    label: "Instagram",
    mark: (
      <>
        <rect x="3.5" y="3.5" width="17" height="17" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <path d="M17 7h.01" />
      </>
    ),
  },
  {
    key: "youtube",
    label: "YouTube",
    mark: (
      <>
        <rect x="2.5" y="5.5" width="19" height="13" rx="4" />
        <path d="m10 9.5 4.5 2.5-4.5 2.5v-5Z" />
      </>
    ),
  },
];

/** The payment methods the Store's online gateway takes right now - none while
 * online payment is off, so nothing is claimed. */
function usePaymentMethods(currency: string | undefined): string[] {
  const [methods, setMethods] = useState<string[]>([]);
  useEffect(() => {
    if (!currency) return;
    let live = true;
    storeHostApi.paymentOption(currency).then(
      (o) => live && setMethods(o?.available ? (o.methods ?? []) : []),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [currency]);
  return methods;
}

/** "Back to top": a round button once the page has scrolled well down. */
function BackToTop() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const onScroll = () => setShown(window.scrollY > 600);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  if (!shown) return null;
  return (
    <button
      type="button"
      className={styles.backToTop}
      aria-label="Back to top"
      onClick={() => {
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
      }}
    >
      <Icon name="arrowUp" size={20} />
    </button>
  );
}

/** The footer (2026-12-03): the Store's brand and contacts, every product on
 * sale, Support, Partners and Legal; then the company's registered details,
 * its social links and the payment methods - each shown only once the Super
 * Admin has set it (Settings > Company details) or the gateway reports it,
 * never a placeholder. */
function StoreFooter({ page }: { page: PublicStorePage | null }) {
  const site = useSite();
  const partner = usePartnerHref();
  const myAccount = useMyAccount();
  const account = useStoreAccount();
  const products = (page?.products ?? []).filter((p) => p.status === "available");
  const methods = usePaymentMethods(site?.catalog_currency || page?.currency || undefined);
  const company = site?.company;
  const socials = SOCIALS.flatMap((s) => {
    const url = company?.social_links?.[s.key];
    return typeof url === "string" && url.startsWith("https://") ? [{ ...s, url }] : [];
  });
  const registered = [
    company?.legal_name,
    company?.cin ? `CIN: ${company.cin}` : "",
    company?.gstin ? `GSTIN: ${company.gstin}` : "",
  ].filter((x): x is string => Boolean(x && x.trim()));
  const year = new Date().getFullYear();
  return (
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <div className={styles.footerBrand}>
          <span className={styles.footerLogo}>
            <Logo onBand />
            <span className={styles.storeBadge}>Store</span>
          </span>
          <p>The WorkEasy360 Digital Store: business apps, plans and credits for your organization, bought with one account.</p>
          {site?.support_email && (
            <p className={styles.footerContact}>
              <Icon name="mail" size={16} /> <a href={`mailto:${site.support_email}`}>{site.support_email}</a>
            </p>
          )}
          {site?.sales_email && site.sales_email !== site.support_email && (
            <p className={styles.footerContact}>
              <Icon name="chat" size={16} /> Sales: <a href={`mailto:${site.sales_email}`}>{site.sales_email}</a>
            </p>
          )}
          {company?.support_phone && (
            <p className={styles.footerContact}>
              <Icon name="phone" size={16} /> <a href={`tel:${company.support_phone.replace(/[^\d+]/g, "")}`}>{company.support_phone}</a>
            </p>
          )}
          {socials.length > 0 && (
            <ul className={styles.socials} aria-label="WorkEasy360 on social media">
              {socials.map((s) => (
                <li key={s.key}>
                  <a href={s.url} target="_blank" rel="noopener noreferrer" aria-label={`WorkEasy360 on ${s.label}`}>
                    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                      {s.mark}
                    </svg>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
        <nav aria-label="Products" className={styles.footerCol}>
          <h2>Products</h2>
          <ul>
            {products.map((p) => (
              <li key={p.code}>
                <Link href={storePaths.product(p.slug)}>{p.title}</Link>
              </li>
            ))}
            <li>
              <Link href={storePaths.products}>All products</Link>
            </li>
            <li>
              <Link href={storePaths.recharge}>Recharge</Link>
            </li>
          </ul>
        </nav>
        <nav aria-label="Support" className={styles.footerCol}>
          <h2>Support</h2>
          <ul>
            <li>
              <Link href={storePaths.help}>Help & FAQs</Link>
            </li>
            <li>
              <Link href={`${storePaths.help}#contact`}>Contact support</Link>
            </li>
            <li>
              {account.status === "signed_in" ? (
                <button type="button" className={styles.footerLinkButton} onClick={() => void myAccount.open(myAccountLinks(account.organization?.slug ?? null)[0].path)}>
                  My Account
                </button>
              ) : (
                <Link href="/login?next=%2Fstore">Sign in</Link>
              )}
            </li>
          </ul>
        </nav>
        <nav aria-label="Partners" className={styles.footerCol}>
          <h2>Partners</h2>
          <ul>
            <li>
              <Link href={storePaths.partners}>Become a Partner</Link>
            </li>
            <li>
              <Link href={`${storePaths.partners}#affiliate`}>Affiliate programme</Link>
            </li>
            <li>
              <Link href={`${storePaths.partners}#reseller`}>Reseller programme</Link>
            </li>
            <li>
              <a href={partner(partnerPaths.signIn)}>Partner sign in</a>
            </li>
          </ul>
        </nav>
        <nav aria-label="Legal" className={styles.footerCol}>
          <h2>Legal</h2>
          <ul>
            {POLICIES.map((p) => (
              <li key={p.key}>
                <Link href={storePaths.policy(p.key)}>{p.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <div className={styles.footerBottom}>
        <div className={styles.footerBottomInner}>
          <div className={styles.footerLegal}>
            <p>© {year} WorkEasy360. All rights reserved.</p>
            {registered.length > 0 && <p>{registered.join(" · ")}</p>}
            {company?.address && <p className={styles.footerAddress}>{company.address}</p>}
          </div>
          {methods.length > 0 && (
            <ul className={styles.payments} aria-label="Payment methods accepted">
              {methods.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <BackToTop />
    </footer>
  );
}

/** The Store's frame around a page, with the buyer's account state shared by the
 * header and the page. */
export function StoreShell({ children }: { children: ReactNode }) {
  return (
    <StoreAccountProvider>
      <ProductAccessProvider>
        <ShellBody>{children}</ShellBody>
      </ProductAccessProvider>
    </StoreAccountProvider>
  );
}

const CatalogContext = createContext<LoadedCatalog | null>(null);

/** The public catalog the frame already loaded (menus, footer) - `null` while it
 * loads, or outside a Store frame. */
export function useShellCatalog(): PublicStorePage | null {
  return useContext(CatalogContext)?.page ?? null;
}

/** The same, with whether its load failed and a way to try again (the Store
 * home's error state). Outside a Store frame: nothing loaded, nothing failed. */
export function useShellCatalogState(): LoadedCatalog {
  return useContext(CatalogContext) ?? { page: null, failed: false, retry: () => undefined };
}

function ShellBody({ children }: { children: ReactNode }) {
  const loaded = useLoadedCatalog();
  const page = loaded.page;
  return (
    <CatalogContext.Provider value={loaded}>
      <div className={styles.shell}>
        <StoreHeaderBar page={page} />
        <main id="w360-main" className={styles.main}>
          {children}
        </main>
        <StoreFooter page={page} />
      </div>
    </CatalogContext.Provider>
  );
}
