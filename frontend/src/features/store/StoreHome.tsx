"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { productShortName } from "@/components/productGlyph";
import { Icon } from "@/components/sidebar/icons";
import type { PublicStoreCard, PublicStorePage } from "@/lib/api/public";
import { categoryIcon, StoreIcon } from "@/features/storefront/storeIcons";
import { accentOf, freeOffers, GlyphTile, ProductCard } from "./ProductCard";
import { useShellCatalogState } from "./StoreShell";
import { storePaths } from "./links";
import shell from "./Store.module.css";
import styles from "./StoreHome.module.css";

/**
 * The Store's home (Store redesign 2026-11-30; the owner's "MNC level" polish
 * and reference image, 2026-12-03), top to bottom:
 *
 *   a light-green hero with the products as chips around a WorkEasy360 hub;
 *   the categories as one row of pills (a scroller with arrows when they
 *   overflow); every product, four across on a wide screen; Recharge and Become
 *   a Partner side by side; five benefits; how buying works in four steps; why
 *   WorkEasy360 beside the FAQs card.
 *
 * Every product, category, badge and price is the public catalog's
 * (`GET public/store`), so a product the Super Admin publishes appears here with
 * no code change - in the hero, the pills and the grid. The Featured / Popular /
 * Best for Teams views are the Super Admin's own flags and show only when a
 * product carries one; the benefits name only what the catalog and the platform
 * actually do - never a promise of their own.
 */

type Card = PublicStoreCard & { highlights?: string[]; features?: { name: string }[] };

function offersSomethingFree(page: PublicStorePage | null): boolean {
  return (page?.products ?? []).some((p) => freeOffers(p).length > 0);
}

function onSale(page: PublicStorePage | null): Card[] {
  return ((page?.products ?? []) as Card[]).filter((p) => p.status === "available");
}

/** "CRM, Books, Projects, Help Desk and Booking" - the products on sale, in the
 * catalog's order; a long list ends "and more". */
export function productList(products: { title: string }[], most = 6): string {
  const names = products.map((p) => productShortName(p.title));
  if (names.length === 0) return "";
  if (names.length > most) return `${names.slice(0, most).join(", ")} and more`;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// --- hero ------------------------------------------------------------------------------------

/** Where chip `i` of `n` sits on the ring around the hub (percent of the
 * picture): evenly spaced, the first at the top. */
function ringSlot(i: number, n: number): [number, number] {
  const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(n, 1);
  return [50 + 40 * Math.cos(angle), 50 + 38 * Math.sin(angle)];
}

/** How many chips the ring holds before it gets crowded. */
const RING = 8;

/** The hero's picture: every product on sale as a chip - its icon and short name,
 * a link to its page - around one WorkEasy360 hub. */
function HeroArt({ products }: { products: Card[] }) {
  const chips = products.slice(0, RING);
  return (
    <div className={styles.heroArt}>
      <svg className={styles.heroLines} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <ellipse cx="50" cy="50" rx="40" ry="38" vectorEffect="non-scaling-stroke" />
        {chips.map((p, i) => {
          const [x, y] = ringSlot(i, chips.length);
          return <line key={p.code} x1="50" y1="50" x2={x} y2={y} vectorEffect="non-scaling-stroke" />;
        })}
      </svg>
      <span className={styles.hub} aria-hidden="true">
        <span className={styles.hubMark}>
          <Icon name="layers" size={26} />
        </span>
        <strong>WorkEasy360</strong>
        <span>Business Suite</span>
      </span>
      {chips.length > 0 ? (
        <ul className={styles.heroChips} aria-label="Products on the Store">
          {chips.map((p, i) => {
            const [x, y] = ringSlot(i, chips.length);
            return (
              <li key={p.code} style={{ left: `${x}%`, top: `${y}%` }}>
                <Link href={storePaths.product(p.slug)} className={styles.heroChip} aria-label={p.title}>
                  <GlyphTile item={p} accent={accentOf(p)} size={30} />
                  <span>{productShortName(p.title)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <ul className={styles.heroChips} aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((i) => {
            const [x, y] = ringSlot(i, 6);
            return <li key={i} className={styles.heroChipBlank} style={{ left: `${x}%`, top: `${y}%` }} />;
          })}
        </ul>
      )}
    </div>
  );
}

function Hero({ page }: { page: PublicStorePage | null }) {
  const products = onSale(page);
  const list = productList(products);
  return (
    <section className={styles.hero} aria-labelledby="store-hero-title">
      <div className={styles.heroText}>
        <h1 id="store-hero-title" className={styles.heroTitle}>
          <span className={styles.heroLine}>One Marketplace for All Your</span> <span className={styles.heroAccent}>Business Software Needs</span>
        </h1>
        <p className={styles.heroLead}>
          {list
            ? `Discover and run ${list} - all in one place, with one WorkEasy360 account.`
            : "Discover and run your business apps - all in one place, with one WorkEasy360 account."}
        </p>
        <div className={styles.heroCtas}>
          <a href="#products" className={`${shell.primary} ${styles.heroButton}`}>
            Explore Products <Icon name="arrowRight" size={18} />
          </a>
          <a href="#how-it-works" className={`${shell.secondary} ${styles.heroButton}`}>
            <Icon name="play" size={16} /> How It Works
          </a>
        </div>
        <ul className={styles.heroPoints}>
          {["Trusted by businesses", "Easy to start", "Scalable for growth"].map((p) => (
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

/** A row that scrolls sideways: no browser scrollbar, a fade at an edge with more
 * beyond it, and an arrow button there. */
function useScroller() {
  const ref = useRef<HTMLUListElement | null>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setEdges((now) => {
      const next = { start: el.scrollLeft > 2, end: max - el.scrollLeft > 2 };
      return now.start === next.start && now.end === next.end ? now : next;
    });
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      el.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);
  const by = (direction: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy?.({ left: direction * Math.max(160, el.clientWidth * 0.6), behavior: reduce ? "auto" : "smooth" });
  };
  return { ref, edges, measure, by };
}

function CategoryBar({ page, category, onChange }: { page: PublicStorePage | null; category: string; onChange: (value: string) => void }) {
  // Only categories with something to show: a new one appears once the Super
  // Admin publishes a product in it.
  const categories = (page?.facets.categories ?? []).filter((c) => c.count > 0);
  const { ref: listRef, edges, measure, by } = useScroller();
  useEffect(measure, [measure, categories.length]);
  if (page !== null && categories.length === 0) return null;
  return (
    <nav className={styles.categories} aria-label="Product categories" data-fade-start={edges.start || undefined} data-fade-end={edges.end || undefined}>
      {edges.start && (
        <button type="button" className={`${styles.scrollArrow} ${styles.scrollStart}`} aria-label="Scroll categories left" onClick={() => by(-1)}>
          <Icon name="chevronLeft" size={18} />
        </button>
      )}
      <ul className={styles.categoryList} ref={listRef}>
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
      {edges.end && (
        <button type="button" className={`${styles.scrollArrow} ${styles.scrollEnd}`} aria-label="Scroll categories right" onClick={() => by(1)}>
          <Icon name="chevronRight" size={18} />
        </button>
      )}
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

/** Skeleton cards while the catalog loads. */
const LOADING_CARDS = 4;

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
  const counts = useMemo(() => new Map((page?.facets.collections ?? []).map((c) => [c.value, c.count])), [page]);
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

  // Every matching product (2026-12-03: the home showed six of seven and hid one).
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
  const filtered = Boolean(browsing || view !== defaultView);
  const clear = () => {
    setQuery("");
    setView(null);
    onCategory("");
  };

  return (
    <section id="products" className={styles.products} aria-labelledby="products-title">
      <div className={styles.productsHead}>
        <div className={styles.headText}>
          <h2 id="products-title" className={styles.sectionTitle}>
            {category ? category : "Explore Our Business Software"}
          </h2>
          <p className={styles.sectionLead}>A curated marketplace of business apps to run, manage and grow your organization.</p>
        </div>
        <div className={styles.search}>
          <label htmlFor={searchId} className="w360-visually-hidden">
            Search products by name, description, category or feature
          </label>
          <Icon name="search" size={16} />
          <input id={searchId} type="search" placeholder="Search products in store…" value={query} maxLength={60} onChange={(e) => setQuery(e.target.value)} />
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
            {matching.length === 0 ? "No products found" : `${matching.length} ${matching.length === 1 ? "product" : "products"}`}
            {query.trim() ? ` for “${query.trim()}”` : ""}
          </p>
        )}
        {filtered && (
          <button type="button" className={`${shell.ghost} ${styles.clear}`} onClick={clear}>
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
          {Array.from({ length: LOADING_CARDS }, (_, i) => (
            <li key={i} className={styles.skeleton} aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </li>
          ))}
        </ul>
      ) : matching.length === 0 ? (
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
          {matching.map((card) => (
            <ProductCard key={card.code} card={card} />
          ))}
        </ul>
      )}

      {page !== null && page.products.length > 0 && (
        <div className={styles.centerRow}>
          <Link href={viewAllHref(category, query)} className={shell.secondary}>
            View All Products <Icon name="arrowRight" size={16} />
          </Link>
        </div>
      )}
    </section>
  );
}

// --- promotions ------------------------------------------------------------------------------

const PROMOS = [
  {
    key: "recharge",
    icon: "wallet",
    title: "Recharge & Buy Credits",
    text: "Add AI credits, messaging and API balance for uninterrupted business operations.",
    href: storePaths.recharge,
    action: "Recharge Now",
  },
  {
    key: "partner",
    icon: "handshake",
    title: "Become a Partner",
    text: "Earn with the WorkEasy360 Affiliate or Reseller Programme.",
    href: storePaths.partners,
    action: "Join Partner Program",
  },
];

function Promos() {
  return (
    <section className={styles.promos} aria-label="More from the Store">
      {PROMOS.map((p) => (
        <div key={p.key} className={styles.promo}>
          <span className={styles.promoIcon} aria-hidden="true">
            <Icon name={p.icon} size={28} />
          </span>
          <div className={styles.promoText}>
            <h2 className={styles.promoTitle}>{p.title}</h2>
            <p>{p.text}</p>
          </div>
          <Link href={p.href} className={`${shell.primary} ${styles.promoButton}`}>
            {p.action} <Icon name="arrowRight" size={16} />
          </Link>
        </div>
      ))}
    </section>
  );
}

// --- benefits, how it works, why WorkEasy360 -----------------------------------------------

function Benefits({ page }: { page: PublicStorePage | null }) {
  const items = [
    offersSomethingFree(page)
      ? { icon: "rocket", title: "Start Free", text: "Free plans and trials on eligible products" }
      : { icon: "tag", title: "Clear Prices", text: "See the price and GST before you pay" },
    { icon: "card", title: "Flexible Plans", text: "Choose the plan and billing period that fits" },
    { icon: "layers", title: "Unified Ecosystem", text: "One WorkEasy360 account for every product" },
    { icon: "shield", title: "Secure Checkout", text: "Nothing activates until payment is confirmed" },
    { icon: "smartphone", title: "Web & Mobile Access", text: "Open your apps in any browser, on desktop or phone" },
  ];
  return (
    <ul className={styles.benefits} aria-label="Why the WorkEasy360 Store">
      {items.map((b) => (
        <li key={b.title}>
          <span className={styles.benefitIcon} aria-hidden="true">
            <Icon name={b.icon} size={22} />
          </span>
          <strong>{b.title}</strong>
          <span>{b.text}</span>
        </li>
      ))}
    </ul>
  );
}

const STEPS = [
  { icon: "search", title: "Choose Product", text: "Browse the Store and pick the app your business needs." },
  { icon: "layers", title: "Select Plan", text: "Choose a free, trial or paid plan and billing period." },
  { icon: "userPlus", title: "Create Account", text: "Sign in or create your WorkEasy360 account and check out." },
  { icon: "rocket", title: "Start Using", text: "Open the product from My Products with one sign-in." },
];

function HowItWorks() {
  return (
    <section id="how-it-works" className={styles.how} aria-labelledby="how-title">
      <div className={styles.centerHead}>
        <h2 id="how-title" className={styles.sectionTitle}>
          How It Works
        </h2>
        <p className={styles.sectionLead}>Get started with WorkEasy360 in four simple steps.</p>
      </div>
      <ol className={styles.steps}>
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <span className={styles.stepNumber} aria-hidden="true">
              {i + 1}
            </span>
            <span className={styles.stepIcon} aria-hidden="true">
              <Icon name={s.icon} size={24} />
            </span>
            <strong>
              <span className="w360-visually-hidden">Step {i + 1}: </span>
              {s.title}
            </strong>
            <span className={styles.stepText}>{s.text}</span>
            {i < STEPS.length - 1 && (
              <span className={styles.stepArrow} aria-hidden="true">
                <Icon name="arrowRight" size={18} />
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className={styles.centerRow}>
        <Link href={`${storePaths.help}#purchase`} className={shell.secondary}>
          View Detailed Guide <Icon name="arrowRight" size={16} />
        </Link>
      </div>
    </section>
  );
}

const REASONS = [
  { icon: "apps", title: "All-in-One Business Apps", text: "Sales, finance, projects, support, HR and more - from one Store." },
  { icon: "shield", title: "Trusted & Secure", text: "One protected sign-in, verified checkout and GST invoices." },
  { icon: "chart", title: "Built for Growth", text: "Add products, seats and credits as your organization grows." },
  { icon: "headset", title: "Business-Ready Support", text: "Help articles, FAQs and a support team when you need them." },
];

function WhyWorkEasy() {
  return (
    <section className={styles.why} aria-labelledby="why-title">
      <div className={styles.whyMain}>
        <h2 id="why-title" className={styles.sectionTitle}>
          Why Choose WorkEasy360
        </h2>
        <p className={styles.sectionLead}>Everything your business runs on, bought and managed in one place.</p>
        <ul className={styles.reasons}>
          {REASONS.map((r) => (
            <li key={r.title}>
              <span className={styles.reasonIcon} aria-hidden="true">
                <Icon name={r.icon} size={22} />
              </span>
              <span>
                <strong>{r.title}</strong>
                <span>{r.text}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
      <aside className={styles.faqCard} aria-labelledby="faq-card-title">
        <span className={styles.promoIcon} aria-hidden="true">
          <Icon name="help" size={28} />
        </span>
        <h2 id="faq-card-title" className={styles.promoTitle}>
          Have Questions?
        </h2>
        <p>Plans, trials, payments, GST invoices and refunds - answered in our purchase help.</p>
        <Link href={storePaths.help} className={shell.primary}>
          View FAQs <Icon name="arrowRight" size={16} />
        </Link>
      </aside>
    </section>
  );
}

export function StoreHomeScreen() {
  const { page, failed, retry } = useShellCatalogState();
  const [category, setCategory] = useState("");
  return (
    <div className={styles.home}>
      <div className={styles.heroBand}>
        <div className={`${shell.container} ${styles.heroContainer}`}>
          <Hero page={page} />
        </div>
      </div>
      <div className={`${shell.container} ${styles.body}`}>
        <CategoryBar page={page} category={category} onChange={setCategory} />
        <ProductSection page={page} failed={failed} retry={retry} category={category} onCategory={setCategory} />
        <Promos />
        <Benefits page={page} />
        <HowItWorks />
        <WhyWorkEasy />
      </div>
    </div>
  );
}
