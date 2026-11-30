"use client";

import { useId, useMemo, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/sidebar/icons";
import type { PublicStoreCard, PublicStorePage } from "@/lib/api/public";
import { categoryIcon, StoreIcon } from "@/features/storefront/storeIcons";
import { accentOf, CardIcon, freeOffers, ProductCard } from "./ProductCard";
import { useShellCatalogState } from "./StoreShell";
import { storePaths } from "./links";
import shell from "./Store.module.css";
import styles from "./StoreHome.module.css";

/**
 * The Store's home - the Store redesign (2026-11-30, the owner's brief and
 * reference image): a compact hero, the categories as one scrolling row, the
 * products as a compact three-column marketplace (six at first) beside the
 * Recharge and Become a Partner cards, a strip of benefits and how buying works
 * in four steps.
 *
 * Every product, category, badge and price is the public catalog's
 * (`GET public/store`), so a product the Super Admin publishes appears here with
 * no code change. The Featured / Popular / Best for Teams views are the Super
 * Admin's own flags and show only when a product carries one; the benefits name
 * only what the catalog and the platform actually do - never a promise of their
 * own.
 */

type Card = PublicStoreCard & { highlights?: string[]; features?: { name: string }[] };

/** How many products the home shows before "View All Products". */
const SHOWN = 6;

function shortName(card: Card): string {
  return card.title.replace(/^(workeasy|easy)\s*/i, "").trim() || card.title;
}

function offersSomethingFree(page: PublicStorePage | null): boolean {
  return (page?.products ?? []).some((p) => freeOffers(p).length > 0);
}

// --- hero ------------------------------------------------------------------------------------

/** Where the hero's product tiles sit around the WorkEasy360 hub (percent of the
 * picture; the hub is at 50 / 52). */
const SLOTS: [number, number][] = [
  [19, 17],
  [81, 17],
  [88, 56],
  [69, 89],
  [31, 89],
  [12, 56],
];

/** The hero's picture: the platform's own products as tiles connected to one
 * WorkEasy360 hub. Decoration only - named by the text beside it. */
function HeroArt({ products }: { products: Card[] }) {
  const tiles = products.slice(0, SLOTS.length);
  return (
    <div className={styles.heroArt} aria-hidden="true">
      <svg className={styles.heroLines} viewBox="0 0 100 100" preserveAspectRatio="none">
        {SLOTS.slice(0, Math.max(tiles.length, 4)).map(([x, y]) => (
          <line key={`${x}-${y}`} x1="50" y1="52" x2={x} y2={y} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <span className={styles.hub}>
        <Icon name="layers" size={26} />
        <strong>WorkEasy360</strong>
      </span>
      {tiles.length === 0
        ? SLOTS.slice(0, 4).map(([x, y]) => <span key={`${x}-${y}`} className={`${styles.heroTile} ${styles.heroTileBlank}`} style={{ left: `${x}%`, top: `${y}%` }} />)
        : tiles.map((p, i) => (
            <span key={p.code} className={styles.heroTile} style={{ left: `${SLOTS[i][0]}%`, top: `${SLOTS[i][1]}%` }}>
              <CardIcon item={p} accent={accentOf(p)} size={28} />
              <span>{shortName(p)}</span>
            </span>
          ))}
    </div>
  );
}

function Hero({ page }: { page: PublicStorePage | null }) {
  const products = ((page?.products ?? []) as Card[]).filter((p) => p.status === "available");
  const points = [
    "One account for every product",
    "Flexible subscription plans",
    offersSomethingFree(page) ? "Free plans and trials on eligible products" : "Clear prices before you pay",
    "Secure, verified checkout",
  ];
  return (
    <section className={styles.hero} aria-labelledby="store-hero-title">
      <div className={styles.heroText}>
        <h1 id="store-hero-title" className={styles.heroTitle}>
          All Your Business Apps in <span className={styles.heroAccent}>One Platform</span>
        </h1>
        <p className={styles.heroLead}>Run your business with CRM, Books, Projects, HelpDesk, LMS and more — all in one place.</p>
        <div className={styles.heroCtas}>
          <a href="#products" className={`${shell.primary} ${styles.heroPrimary}`}>
            Explore Products <Icon name="arrowRight" size={18} />
          </a>
          <a href="#how-it-works" className={styles.heroSecondary}>
            <Icon name="play" size={16} /> How It Works
          </a>
        </div>
        <ul className={styles.heroPoints}>
          {points.map((p) => (
            <li key={p}>
              <Icon name="checkCircle" size={18} /> {p}
            </li>
          ))}
        </ul>
      </div>
      <HeroArt products={products} />
    </section>
  );
}

// --- categories ----------------------------------------------------------------------------

function CategoryBar({ page, category, onChange }: { page: PublicStorePage | null; category: string; onChange: (value: string) => void }) {
  // Only categories with something to show: a new one appears once the Super
  // Admin publishes a product in it.
  const categories = (page?.facets.categories ?? []).filter((c) => c.count > 0);
  if (page !== null && categories.length === 0) return null;
  return (
    <nav className={styles.categories} aria-label="Product categories">
      <ul className={styles.categoryList}>
        {page === null ? (
          [0, 1, 2, 3, 4].map((i) => <li key={i} className={`${styles.categoryPill} ${styles.skeletonPill}`} aria-hidden="true" />)
        ) : (
          <>
            <li>
              <button type="button" className={styles.categoryPill} aria-pressed={category === ""} onClick={() => onChange("")}>
                <StoreIcon name="grid" size={18} /> All Products
              </button>
            </li>
            {categories.map((c) => (
              <li key={c.value}>
                <button type="button" className={styles.categoryPill} aria-pressed={category === c.value} onClick={() => onChange(category === c.value ? "" : c.value)}>
                  <StoreIcon name={categoryIcon(c.label)} size={18} /> {c.label}
                </button>
              </li>
            ))}
          </>
        )}
      </ul>
    </nav>
  );
}

// --- products ------------------------------------------------------------------------------

/** The discovery views: the Super Admin's flags (`collections`), shown only
 * when at least one product carries the flag. */
const VIEWS: { key: string; label: string }[] = [
  { key: "featured", label: "Featured" },
  { key: "popular", label: "Popular" },
  { key: "teams", label: "Best for Teams" },
  { key: "all", label: "All Products" },
];

function searchText(p: Card): string {
  return [
    p.title,
    p.name,
    p.summary,
    p.tagline,
    p.description,
    p.category,
    p.subcategory ?? "",
    ...(p.tags ?? []),
    ...(p.highlights ?? []),
    ...(p.features ?? []).map((f) => f.name),
  ]
    .join(" ")
    .toLowerCase();
}

function viewAllHref(category: string, query: string): string {
  const params = new URLSearchParams();
  if (category) params.set("category", category);
  if (query.trim()) params.set("q", query.trim());
  const qs = params.toString();
  return qs ? `${storePaths.products}?${qs}` : storePaths.products;
}

function ProductSection({
  page,
  failed,
  retry,
  category,
  onCategory,
}: {
  page: PublicStorePage | null;
  failed: boolean;
  retry: () => void;
  category: string;
  onCategory: (value: string) => void;
}) {
  const searchId = useId();
  const [query, setQuery] = useState("");
  const counts = useMemo(() => {
    const byKey = new Map((page?.facets.collections ?? []).map((c) => [c.value, c.count]));
    return byKey;
  }, [page]);
  const views = VIEWS.filter((v) => v.key === "all" || (counts.get(v.key) ?? 0) > 0);
  const defaultView = views.some((v) => v.key === "featured") ? "featured" : "all";
  const [chosenView, setView] = useState<string | null>(null);
  // A category or a search looks across every product; a view (Featured,
  // Popular, Best for Teams) is the other way in, and picking one clears them.
  const browsing = Boolean(category || query.trim());
  const view = browsing ? "all" : chosenView && views.some((v) => v.key === chosenView) ? chosenView : defaultView;
  const chooseView = (key: string) => {
    setView(key);
    setQuery("");
    onCategory("");
  };

  const matching = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return ((page?.products ?? []) as Card[])
      .filter((p) => view === "all" || (p.badges ?? []).includes(view))
      .filter((p) => !category || p.category === category)
      .filter((p) => {
        if (words.length === 0) return true;
        const text = searchText(p);
        return words.every((w) => text.includes(w));
      });
  }, [page, view, category, query]);
  const shown = matching.slice(0, SHOWN);
  const filtered = Boolean(browsing || view !== defaultView);
  const clear = () => {
    setQuery("");
    setView(null);
    onCategory("");
  };
  const heading = category || (view === "all" ? "All Products" : (VIEWS.find((v) => v.key === view)?.label ?? "Products"));

  return (
    <section id="products" className={styles.products} aria-labelledby="products-title">
      <div className={styles.productsMain}>
        <div className={styles.productsHead}>
          <h2 id="products-title" className={styles.sectionTitle}>
            {heading}
          </h2>
          <div className={styles.search}>
            <label htmlFor={searchId} className="w360-visually-hidden">
              Search products by name, description, category or feature
            </label>
            <Icon name="search" size={16} />
            <input
              id={searchId}
              type="search"
              placeholder="Search products"
              value={query}
              maxLength={60}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        <div className={styles.productsBar}>
          {views.length > 1 && (
            <div className={styles.views} role="group" aria-label="Show">
              {views.map((v) => (
                <button key={v.key} type="button" className={styles.view} aria-pressed={view === v.key} onClick={() => chooseView(v.key)}>
                  {v.label}
                </button>
              ))}
            </div>
          )}
          {page !== null && (
            <p className={styles.resultCount} aria-live="polite">
              {matching.length === 0
                ? "No products found"
                : matching.length > shown.length
                  ? `Showing ${shown.length} of ${matching.length} products`
                  : `${matching.length} ${matching.length === 1 ? "product" : "products"}`}
              {query.trim() ? ` for “${query.trim()}”` : ""}
            </p>
          )}
          {filtered && (
            <button type="button" className={styles.clear} onClick={clear}>
              <Icon name="x" size={14} /> Clear filters
            </button>
          )}
        </div>

        {page === null && failed ? (
          <div className={`${shell.card} ${styles.state}`} role="alert">
            <Icon name="alert" size={22} />
            <p>We could not load the products just now.</p>
            <button type="button" className={shell.secondary} onClick={retry}>
              <Icon name="refresh" size={16} /> Try again
            </button>
          </div>
        ) : page === null ? (
          <ul className={styles.grid} aria-busy="true" aria-label="Loading products">
            {Array.from({ length: SHOWN }, (_, i) => (
              <li key={i} className={styles.skeleton} aria-hidden="true">
                <span />
                <span />
                <span />
              </li>
            ))}
          </ul>
        ) : shown.length === 0 ? (
          <div className={`${shell.card} ${styles.state}`}>
            <Icon name="search" size={22} />
            <p>{page.products.length === 0 ? "No products are on sale yet. Please check back soon." : "No product matches that. Try another word or category."}</p>
            {filtered && (
              <button type="button" className={shell.secondary} onClick={clear}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <ul className={styles.grid}>
            {shown.map((card) => (
              <ProductCard key={card.code} card={card} />
            ))}
          </ul>
        )}

        {page !== null && page.products.length > 0 && (
          <div className={styles.viewAllRow}>
            <Link href={viewAllHref(category, query)} className={styles.viewAll}>
              View All Products <Icon name="chevronRight" size={16} />
            </Link>
          </div>
        )}
      </div>
      <PromoSidebar />
    </section>
  );
}

function PromoSidebar() {
  return (
    <aside className={styles.promos} aria-label="More from the Store">
      <div className={`${styles.promo} ${styles.promoRecharge}`}>
        <span className={styles.promoIcon} aria-hidden="true">
          <Icon name="wallet" size={24} />
        </span>
        <h2 className={styles.promoTitle}>Recharge &amp; Buy Credits</h2>
        <p>Add AI credits, messaging and API balance for uninterrupted business operations.</p>
        <Link href={storePaths.recharge} className={shell.primary}>
          Recharge Now <Icon name="chevronRight" size={16} />
        </Link>
        <span className={styles.promoArt} aria-hidden="true">
          <Icon name="coins" size={72} />
        </span>
      </div>
      <div className={`${styles.promo} ${styles.promoPartner}`}>
        <span className={styles.promoIcon} aria-hidden="true">
          <Icon name="handshake" size={24} />
        </span>
        <h2 className={styles.promoTitle}>Become a Partner</h2>
        <p>Earn with the WorkEasy360 Affiliate or Reseller Programme.</p>
        <Link href={storePaths.partners} className={shell.primary}>
          Join Partner Program <Icon name="chevronRight" size={16} />
        </Link>
        <span className={styles.promoArt} aria-hidden="true">
          <Icon name="users" size={72} />
        </span>
      </div>
    </aside>
  );
}

// --- benefits and how it works -------------------------------------------------------------

function Benefits({ page }: { page: PublicStorePage | null }) {
  const items = [
    offersSomethingFree(page)
      ? { icon: "rocket", title: "Start Free", text: "Free plans and trials on eligible products" }
      : { icon: "tag", title: "Clear Prices", text: "See the price and GST before you pay" },
    { icon: "card", title: "Flexible Plans", text: "Choose the plan and billing period that fits" },
    { icon: "layers", title: "Unified Ecosystem", text: "One WorkEasy360 account for every product" },
    { icon: "shield", title: "Verified Checkout", text: "Nothing activates until payment is confirmed" },
    { icon: "settings", title: "Easy Activation", text: "Your product is set up for you after checkout" },
  ];
  return (
    <ul className={styles.benefits} aria-label="Why the WorkEasy360 Store">
      {items.map((b) => (
        <li key={b.title}>
          <span className={styles.benefitIcon} aria-hidden="true">
            <Icon name={b.icon} size={20} />
          </span>
          <span>
            <strong>{b.title}</strong>
            <span>{b.text}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const STEPS = [
  { icon: "search", title: "Choose Product", text: "Browse the Store and select the right product." },
  { icon: "layers", title: "Select Plan", text: "Choose an available free, trial or paid subscription plan." },
  { icon: "user", title: "Sign In & Activate", text: "Sign in or create a WorkEasy360 account and complete the required checkout and activation." },
  { icon: "rocket", title: "Start Using", text: "Access the activated product through WorkEasy360 SSO." },
];

function HowItWorks() {
  return (
    <section id="how-it-works" className={styles.how} aria-labelledby="how-title">
      <div className={styles.howHead}>
        <h2 id="how-title" className={styles.sectionTitle}>
          How It Works
        </h2>
        <Link href={`${storePaths.help}#purchase`} className={styles.viewAll}>
          View Detailed Guide <Icon name="chevronRight" size={16} />
        </Link>
      </div>
      <ol className={styles.steps}>
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <span className={styles.stepIcon} aria-hidden="true">
              <Icon name={s.icon} size={20} />
            </span>
            <span className={styles.stepBody}>
              <strong>
                <span className={styles.stepNumber}>Step {i + 1}</span> {s.title}
              </strong>
              <span>{s.text}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function StoreHomeScreen() {
  const { page, failed, retry } = useShellCatalogState();
  const [category, setCategory] = useState("");
  return (
    <div className={`${shell.container} ${styles.home}`}>
      <Hero page={page} />
      <CategoryBar page={page} category={category} onChange={setCategory} />
      <ProductSection page={page} failed={failed} retry={retry} category={category} onCategory={setCategory} />
      <Benefits page={page} />
      <HowItWorks />
    </div>
  );
}
