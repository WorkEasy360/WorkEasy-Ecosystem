"use client";

import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { Icon } from "@/components/sidebar/icons";
import type { PublicStoreProductPage, PublicTax } from "@/lib/api/public";
import { storeHostApi, type StoreRate } from "@/lib/api/storeHost";
import { LoadGate, useLoad } from "@/features/controlplane/ui";
import { usePageTitle } from "@/features/controlplane/kit";
import { MarkdownLite } from "@/features/console/MarkdownLite";
import { comparisonCell } from "@/features/storefront/PlanComparison";
import { shelfPrice, taxNote } from "@/features/storefront/StoreBrowser";
import { useStoreAccount } from "./account";
import { PERIOD_LABEL, PERIOD_MONTHS, PERIOD_TERM, dayLabel, perLabel, periodLabel, termLabel, trialAdjective, trialLength } from "./format";
import { MediaGallery } from "./Gallery";
import { Lightbox } from "./Lightbox";
import { ProductCard, ProductTile, tileIcon } from "./ProductCard";
import { AccessActions, useProductAccess } from "./productAccess";
import type { ProductAccess } from "@/lib/api/productAccess";
import { storePaths } from "./links";
import { useStoreSurface } from "./surface";
import styles from "./ProductPage.module.css";
import shell from "./Store.module.css";

/**
 * One product of the Store (ADR-080, the owner's "Easy CRM - Product Page &
 * Checkout Redesign", pages 1 and 2) - the same page in the public Store and
 * in the User Admin Store, for every product:
 *
 *   left (about two thirds): breadcrumb, logo, category and trial, name, what it
 *   is, three plain facts; the media area (the introduction video first, the
 *   screenshots as thumbnails under it); What you get; Overview; Compare plans
 *   (one column per plan the Super Admin published - however many); Questions
 *   before you buy; App availability.
 *
 *   right (about one third, sticky): every plan option - each plan in each
 *   period it is sold for, and the free trial - its validity and seats, the
 *   price, discount, GST and the total today, and the one action that fits:
 *   Start free trial, Continue to checkout, Upgrade, Change plan.
 *
 * 2026-12-03 (the Store polish brief): a product the organization holds says
 * "Current plan" at the top of the panel, tags and preselects that plan, and
 * offers Upgrade / Change plan only for another one; Compare plans has a sticky
 * header, ticks and crosses, "Pay as you use" and a period switch; Overview adds
 * Integrations, and a testimonials block appears only when the server sends any;
 * on a phone a buy bar keeps the chosen price and action at the bottom.
 *
 * Every plan, price, allowance and link is the server's. The panel's total is an
 * estimate from those prices; the checkout asks the server for the real quote
 * and is handed only identifiers. `preview` (the Super Admin's Product
 * Publisher) draws the same page with nothing to buy and nothing that leaves it.
 */

type Data = PublicStoreProductPage;
type Plan = Data["plans"][number];
type PriceRow = Plan["prices"][number];

export { PERIOD_LABEL, PERIOD_TERM };

/** The meters a plan may include, in words. */
export const METER_LABEL: Record<string, string> = {
  ai_tokens: "AI tokens",
  whatsapp: "WhatsApp messages",
  sms: "SMS messages",
  email: "Emails",
  api_trigger: "API calls",
  webhook: "Webhook deliveries",
};

/** The app stores a product may be listed in, in the order they are shown. */
const APP_ORDER = ["android", "ios", "windows", "macos"] as const;
const APP_LABEL: Record<(typeof APP_ORDER)[number], { label: string; icon: string }> = {
  android: { label: "Android", icon: "phone" },
  ios: { label: "iOS (iPhone & iPad)", icon: "phone" },
  windows: { label: "Desktop (Windows)", icon: "monitor" },
  macos: { label: "Desktop (macOS)", icon: "monitor" },
};

const PREVIEW_NOTE = "Preview - purchasing opens once the product is published";

/** ADR-058: the GST the checkout will add on `taxable` - the server's rule
 * (rate, whole rupees, half up). An estimate; the checkout's quote is the amount. */
export function taxOn(tax: PublicTax | null | undefined, currency: string, taxable: number): number {
  if (!tax || currency !== "INR" || taxable <= 0) return 0;
  return Math.round((taxable * tax.rate_bp) / 1_000_000) * 100;
}

export function priceOf(plan: Plan, interval: string, currency: string | null) {
  const row = plan.prices.find((x) => x.interval === interval && x.amount_minor !== null && (!currency || x.currency === currency));
  return row && row.amount_minor !== null ? { ...row, amount_minor: row.amount_minor } : undefined;
}

export function renewalText(plan: Plan, interval: string, amount: string | null): string {
  const per = perLabel(interval);
  if (plan.renewal_rule === "none") return `Ends after ${termLabel(interval)}; it does not renew.`;
  if (plan.renewal_rule === "manual") return `Renews when you choose to renew${amount ? `, at ${amount} per ${per}` : ""}.`;
  return amount ? `Renews every ${per} at the plan's price, currently ${amount} per ${per}.` : `Renews every ${per}.`;
}

export function rateText(rate: StoreRate): string {
  const per = rate.per_units === 1 ? "each" : `per ${rate.per_units.toLocaleString()}`;
  if (rate.wallet === "ai_credits") return `${rate.unit_amount.toLocaleString()} AI credit${rate.unit_amount === 1 ? "" : "s"} ${per}`;
  return `${shelfPrice(rate.unit_amount, rate.currency)} ${per}`;
}

/** The periods a checkout can sell (one-time prices are not subscriptions). */
const SELLABLE = new Set(Object.keys(PERIOD_MONTHS));

/** One choice of the purchase panel: a plan in one of its periods, or the trial. */
export interface PlanOption {
  key: string;
  kind: "trial" | "plan";
  plan: Plan | null;
  row: (PriceRow & { amount_minor: number }) | null;
  title: string;
  sub: string;
  free: boolean;
  seats: number | null;
}

/** Every option the panel offers, in the Super Admin's order: the trial first
 * (when the product offers one), then each plan in each period it is priced in,
 * shortest period first. Nothing is dropped for being in "another period". */
export function planOptions(data: Data): PlanOption[] {
  const p = data.product;
  const options: PlanOption[] = [];
  const trialPlan = p.trial.available ? data.plans.find((x) => p.trial.plan_codes.includes(x.plan_code)) : undefined;
  if (trialPlan) {
    const length = trialLength(p.trial.duration_days);
    const seats = p.trial.seat_limit ?? trialPlan.included_seats;
    options.push({
      key: `trial:${trialPlan.plan_code}`,
      kind: "trial",
      plan: trialPlan,
      row: null,
      title: "Free trial",
      sub: [length, seats ? `${seats} seat${seats === 1 ? "" : "s"}` : null].filter(Boolean).join(" · "),
      free: true,
      seats,
    });
  }
  for (const plan of data.plans) {
    if (plan.kind !== "standard" || plan.billing_type === "free_trial") continue;
    const rows = plan.prices
      .filter((r): r is PriceRow & { amount_minor: number } => r.amount_minor !== null && SELLABLE.has(r.interval) && (!data.currency || r.currency === data.currency))
      .sort((a, b) => (PERIOD_MONTHS[a.interval] ?? 99) - (PERIOD_MONTHS[b.interval] ?? 99));
    for (const row of rows) {
      const seats = plan.included_seats;
      options.push({
        key: `${plan.plan_version_id}:${row.interval}`,
        kind: "plan",
        plan,
        row,
        title: rows.length > 1 ? `${plan.name} · ${periodLabel(row.interval)}` : plan.name,
        sub: [termLabel(row.interval), `${seats} seat${seats === 1 ? "" : "s"}${row.model === "per_seat" ? " each" : ""}`].join(" · "),
        free: row.amount_minor === 0,
        seats,
      });
    }
  }
  return options;
}

/** The option to start on: the recommended plan's first paid price, else the
 * first paid option, else the trial, else whatever there is. */
function defaultOption(options: PlanOption[]): PlanOption | undefined {
  return (
    options.find((o) => o.kind === "plan" && !o.free && o.plan?.recommended) ??
    options.find((o) => o.kind === "plan" && !o.free) ??
    options.find((o) => o.kind === "trial") ??
    options[0]
  );
}

function scrollBehavior(): ScrollBehavior {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

/** The phone layout's width - where the sticky buy bar appears (2026-12-03). */
const NARROW = "(max-width: 768px)";

function subscribeNarrow(notify: () => void): () => void {
  const query = typeof window !== "undefined" && window.matchMedia ? window.matchMedia(NARROW) : null;
  query?.addEventListener?.("change", notify);
  return () => query?.removeEventListener?.("change", notify);
}

/** Whether the window is phone-width now. Never on the server (and so never in
 * the first paint): the bar appears once the page is running in a browser. */
function useNarrow(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => typeof window !== "undefined" && Boolean(window.matchMedia?.(NARROW).matches),
    () => false,
  );
}

/** A price row's amount per month - how two options are compared ("costs more"). */
function monthly(row: { amount_minor: number; interval: string }): number {
  return row.amount_minor / (PERIOD_MONTHS[row.interval] ?? 1);
}

/** A link - or, in a preview, the same-looking button that does nothing. */
function Action({ preview, href, primary = false, children, label, className = styles.wide }: { preview: boolean; href: string; primary?: boolean; children: ReactNode; label?: string; className?: string }) {
  const classes = `${primary ? shell.primary : shell.secondary} ${className}`;
  if (preview) {
    return (
      <button type="button" className={classes} disabled aria-disabled="true">
        {children}
      </button>
    );
  }
  return (
    <Link href={href} className={classes} aria-label={label}>
      {children}
    </Link>
  );
}

/**
 * What the signed-in organization holds of this product (2026-12-03, the Store
 * polish brief: "owned product state"), from the server's product access - or,
 * in the User Admin Store, the page's own `held_plan_code`. A trial is not a
 * plan held here: its own lines (Trial Active, days left) come from the access
 * actions above the plans. Only dates the server sent are shown.
 */
interface Held {
  planCode: string;
  interval: string | null;
  name: string | null;
  /** "renews 2 Jan 2027" / "ends 2 Jan 2027", or nothing. */
  when: string | null;
}

function heldOf(data: Data, current: ProductAccess | undefined): Held | null {
  const p = data.product;
  if (current) {
    if (current.holding !== "subscription" || !current.current_plan_code) return null;
    const renews = dayLabel(current.renews_at);
    const ends = dayLabel(current.ends_at);
    return {
      planCode: current.current_plan_code,
      interval: current.current_interval ?? null,
      name: current.current_plan_name ?? data.plans.find((x) => x.plan_code === current.current_plan_code)?.name ?? null,
      when: renews ? `renews ${renews}` : ends ? `ends ${ends}` : null,
    };
  }
  if (p.status !== "owned" || !p.held_plan_code) return null;
  const renews = dayLabel(p.renews_at);
  return {
    planCode: p.held_plan_code,
    interval: null,
    name: data.plans.find((x) => x.plan_code === p.held_plan_code)?.name ?? null,
    when: renews ? `renews ${renews}` : null,
  };
}

/** The held plan's option: its plan in its period; with the period unknown,
 * only a plan sold in one period can be told apart. */
function heldKey(options: PlanOption[], held: Held | null): string | null {
  if (!held) return null;
  const mine = options.filter((o) => o.kind === "plan" && o.plan?.plan_code === held.planCode);
  const match = held.interval ? mine.find((o) => o.row?.interval === held.interval) : mine.length === 1 ? mine[0] : undefined;
  return match?.key ?? null;
}

/**
 * The purchase panel's state, worked out once for the panel and the phone's
 * buy bar: the options, the chosen one, its estimate, and the one action that
 * fits it. The hrefs are the checkout's own (`surface.paths`) - identifiers only.
 */
function usePurchase(data: Data, preview: boolean, selected: string | null, qty: number) {
  const p = data.product;
  const surface = useStoreSurface();
  const access = useProductAccess();
  // The Super Admin's preview shows the page as a visitor sees it.
  const current = preview ? undefined : access.products[p.code];
  // A signed-in customer whose organization holds the product, or has had its
  // trial: no trial option (the server would refuse it).
  const trialOpen = !current || current.action === "start_trial";
  const options = planOptions(data).filter((o) => o.kind !== "trial" || trialOpen);
  const held = preview ? null : heldOf(data, current);
  const currentKey = heldKey(options, held);
  // A held product opens on the plan it holds; otherwise the usual default.
  const option = options.find((o) => o.key === selected) ?? options.find((o) => o.key === currentKey) ?? defaultOption(options);
  const row = option?.row ?? null;
  const perSeat = row?.model === "per_seat";
  const seats = perSeat ? qty : 1;
  const amount = row ? row.amount_minor * seats : 0;
  const list = row?.list_amount_minor != null && row.list_amount_minor > row.amount_minor ? row.list_amount_minor * seats : null;
  const setup = row?.setup_fee_minor ?? 0;
  const tax = row ? taxOn(data.tax, row.currency, amount + setup) : 0;
  const currency = row?.currency ?? data.currency ?? "INR";

  // The one action for the chosen option. The trial goes to the trial checkout
  // (it signs in or creates the account, then starts at once); a plan to the
  // checkout with identifiers only. A held product says what buying does now:
  // Upgrade when the choice costs more a month than what is held (a trial or a
  // free plan costs nothing), else Change plan - the same checkout either way.
  let label = "Continue to checkout";
  let href = "";
  if (option?.kind === "trial" && option.plan) {
    label = "Start free trial";
    href = surface.paths.trial(p.code, option.plan.plan_code);
  } else if (option?.plan && row) {
    href = surface.paths.checkout({ plan: option.plan.plan_version_id, interval: row.interval, quantity: seats });
    const heldOption = options.find((o) => o.key === currentKey);
    const heldMonthly = current?.holding === "trial" || current?.free_plan ? 0 : heldOption?.row ? monthly(heldOption.row) : null;
    const costsMore = heldMonthly === null || monthly(row) > heldMonthly;
    if (current?.upgrade_available && costsMore) label = "Upgrade";
    else if (current?.upgrade_available || current?.change_plan_available) label = "Change plan";
    else if (option.free) label = "Get started free";
  }
  const isCurrent = Boolean(option && option.key === currentKey);
  const waiting = Boolean(current?.scheduled);
  return { current, held, currentKey, options, option, row, perSeat, seats, amount, list, setup, tax, currency, label, href, isCurrent, waiting };
}

type Purchase = ReturnType<typeof usePurchase>;

function PurchasePanel({ data, preview, buy, setSelected, setQty }: { data: Data; preview: boolean; buy: Purchase; setSelected: (key: string) => void; setQty: (update: (n: number) => number) => void }) {
  const p = data.product;
  const surface = useStoreSurface();
  const account = useStoreAccount();
  const soon = p.status === "coming_soon";
  const ids = { options: useId(), qty: useId() };
  const [methods, setMethods] = useState<string[] | null>(null);
  const { current, held, currentKey, options, option, row, perSeat, seats, amount, list, setup, tax, currency, label, href, isCurrent, waiting } = buy;
  const holds = current?.action === "open" || current?.action === "setting_up" || current?.action === "retry_setup";

  useEffect(() => {
    let live = true;
    if (preview || !data.currency || surface.kind !== "public") return;
    storeHostApi.paymentOption(data.currency).then(
      (o) => live && setMethods(o?.methods ?? null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [data.currency, preview, surface.kind]);

  if (soon) {
    return (
      <aside className={`${shell.card} ${styles.panel}`} aria-label={`Buy ${p.title}`}>
        <span className={`${shell.chip} ${shell.chipSoon}`}>Coming Soon</span>
        <p className={styles.panelBig}>Not on sale yet</p>
        <p className={styles.hint}>{p.title} is coming soon. Its plans and prices appear here when it goes on sale.</p>
      </aside>
    );
  }

  return (
    <aside className={`${shell.card} ${styles.panel}`} aria-label={`Buy ${p.title}`}>
      {held?.name && (
        <p className={styles.currentPlan}>
          <Icon name="checkCircle" size={18} />
          <span>
            Current plan: <strong>{held.name}</strong>
            {held.when ? ` · ${held.when}` : ""}
          </span>
        </p>
      )}
      {!preview && account.status === "signed_in" && (holds || current?.action === "renew" || current?.action === "ask_owner") && (
        <div className={styles.panelAccess}>
          <AccessActions code={p.code} title={p.title} productSlug={p.slug} showBuy={false} />
        </div>
      )}

      {options.length > 0 ? (
        <fieldset className={styles.options}>
          <legend className="w360-visually-hidden">Choose a plan</legend>
          <div className={`${styles.optionList} ${options.length > 4 ? styles.optionListScroll : ""}`}>
            {options.map((o) => {
              const id = `${ids.options}-${o.key}`;
              return (
                <label key={o.key} htmlFor={id} className={styles.option} data-selected={o.key === option?.key || undefined} data-current={o.key === currentKey || undefined}>
                  <input id={id} type="radio" name={ids.options} checked={o.key === option?.key} onChange={() => setSelected(o.key)} />
                  <span className={styles.optionText}>
                    <strong>
                      {o.title}
                      {o.key === currentKey && <span className={styles.currentTag}>Current</span>}
                      {o.plan?.recommended && o.kind === "plan" && <span className={styles.popular}>Most popular</span>}
                    </strong>
                    <span>{o.sub}</span>
                  </span>
                  <span className={styles.optionPrice}>{o.free ? "Free" : o.row ? shelfPrice(o.row.amount_minor, o.row.currency) : ""}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <p className={styles.hint}>No plan is on sale online yet. Contact us for a quote.</p>
      )}

      {/* The plan held is not bought again (the checkout refuses the same plan
          and period), so it has no seats to choose and no total today. */}
      {option?.plan && row && perSeat && !isCurrent && (
        <div className={styles.qtyRow}>
          <label htmlFor={ids.qty}>Users / seats</label>
          <div className={styles.stepper}>
            <button type="button" aria-label="Fewer seats" disabled={seats <= 1} onClick={() => setQty((n) => Math.max(1, n - 1))}>
              −
            </button>
            <input
              id={ids.qty}
              type="number"
              inputMode="numeric"
              min={1}
              max={option.plan.max_seats ?? 999}
              value={seats}
              onChange={(e) => {
                const n = Math.max(1, Math.min(option.plan?.max_seats ?? 999, Math.trunc(Number(e.target.value) || 1)));
                setQty(() => n);
              }}
            />
            <button type="button" aria-label="More seats" disabled={seats >= (option.plan.max_seats ?? 999)} onClick={() => setQty((n) => n + 1)}>
              +
            </button>
          </div>
        </div>
      )}

      {option && !isCurrent && (
        <dl className={styles.summary}>
          <div>
            <dt>
              {option.kind === "trial" ? `Trial · ${trialLength(p.trial.duration_days) ?? "free"}` : `${option.plan?.name ?? ""} · ${row ? termLabel(row.interval) : ""}`}
              {seats > 1 ? ` × ${seats}` : ""}
            </dt>
            <dd>{shelfPrice(list ?? amount, currency)}</dd>
          </div>
          {list !== null && (
            <div>
              <dt>Discount{row?.discount_bp ? ` (${Math.round(row.discount_bp / 100)}%)` : ""}</dt>
              <dd>−{shelfPrice(list - amount, currency)}</dd>
            </div>
          )}
          {setup > 0 && (
            <div>
              <dt>One-time set-up fee</dt>
              <dd>{shelfPrice(setup, currency)}</dd>
            </div>
          )}
          {data.tax && currency === "INR" && (
            <div>
              <dt>{data.tax.description}</dt>
              <dd>{shelfPrice(tax, currency)}</dd>
            </div>
          )}
          <div className={styles.summaryTotal}>
            <dt>Total today</dt>
            <dd>{shelfPrice(option.kind === "trial" ? 0 : amount + setup + tax, currency)}</dd>
          </div>
        </dl>
      )}

      <div className={styles.panelActions}>
        {option && href && !isCurrent && !waiting ? (
          <Action preview={preview} primary href={href} label={`${label}: ${p.title}`}>
            {label} <Icon name="arrowRight" size={16} />
          </Action>
        ) : waiting ? (
          <p className={styles.hint}>A new plan is already paid for and starts when your current one ends.</p>
        ) : isCurrent ? (
          <p className={styles.hint}>This is your current plan. Choose another plan or period to change it.</p>
        ) : !option ? (
          <Action preview={preview} href={`${storePaths.help}#contact`}>
            Contact sales
          </Action>
        ) : null}
        {!preview && account.status !== "signed_in" && p.trial.available && option?.kind !== "trial" && (
          <p className={styles.hint}>Not sure yet? Choose the free trial above - no payment needed.</p>
        )}
      </div>
      {preview && <p className={styles.previewNote}>{PREVIEW_NOTE}</p>}
      <ul className={styles.trust} aria-label="Buying on WorkEasy360">
        <li>
          <Icon name="lock" size={15} />
          <span>Secure payment{methods && methods.length > 0 ? ` · ${methods.join(", ")}` : ""}</span>
        </li>
        {data.tax && currency === "INR" && (
          <li>
            <Icon name="receipt" size={15} />
            <span>GST invoice in your account</span>
          </li>
        )}
        <li>
          <Icon name="clock" size={15} />
          <span>Opens in My Products right after payment</span>
        </li>
      </ul>
    </aside>
  );
}

/** The phone's buy bar (2026-12-03): the chosen option's price and the panel's
 * own action, kept at the bottom of the screen while the page scrolls. It sits
 * last in the page and sticks, so at the very end it rests in its own place and
 * never covers the footer. Not on wider screens (the panel itself is in view),
 * not in a preview, and not when there is nothing to buy. */
function BuyBar({ data, buy }: { data: Data; buy: Purchase }) {
  const { option, row, amount, currency, label, href, isCurrent, waiting } = buy;
  if (!option || !href || isCurrent || waiting) return null;
  const price = option.kind === "trial" || option.free || !row ? "Free" : `${shelfPrice(amount, currency)}/${perLabel(row.interval)}`;
  const text = label === "Continue to checkout" ? "Buy now" : label;
  return (
    <div className={styles.buyBar}>
      <p className={styles.buyBarPrice}>
        <span>{option.title}</span>
        <strong>{price}</strong>
      </p>
      <Link href={href} className={`${shell.primary} ${styles.buyBarAction}`} aria-label={`${text}: ${data.product.title}`}>
        {text}
      </Link>
    </div>
  );
}

/** A feature card's icon key (the catalog's own set) as one of ours. */
const FEATURE_ICON: Record<string, string> = { customers: "users", board: "layers", cog: "settings" };

/** A card without an icon key (or with the "generic" one) - and a key
 * highlight - gets one from its own words; nothing fits, a tick in a circle.
 * Words, never product codes, so a new product's cards need no code change. */
const WORD_ICON: [RegExp, string][] = [
  [/\blead|contact|customer|client|crm\b/i, "users"],
  [/pipeline|deal|sales|revenue|forecast/i, "chart"],
  [/report|analytic|dashboard|insight|metric|kpi/i, "gauge"],
  [/calendar|schedul|booking|appointment|meeting/i, "calendar"],
  [/follow|reminder|notif|alert/i, "bell"],
  [/task|to-?do|checklist/i, "checkCircle"],
  [/whatsapp|chat|messag|sms|conversation/i, "chat"],
  [/e-?mail|inbox|newsletter/i, "mail"],
  [/automat|workflow|trigger|rule/i, "bolt"],
  [/\bai\b|smart|assistant|predict/i, "sparkles"],
  [/invoice|billing|payment|gst|tax|account|expense/i, "receipt"],
  [/secur|permission|role|privacy|access|compliance/i, "shield"],
  [/integrat|api|webhook|connect|sync/i, "puzzle"],
  [/mobile|app\b|android|ios|phone/i, "smartphone"],
  [/ticket|support|help ?desk|sla/i, "headset"],
  [/team|user|staff|employee|people|hr\b/i, "users"],
  [/project|board|kanban|sprint/i, "columns"],
  [/time|attendance|track/i, "clock"],
  [/import|upload|file|document/i, "upload"],
  [/export|download|backup/i, "download"],
  [/campaign|marketing|promot/i, "megaphone"],
  [/wallet|credit|payout/i, "wallet"],
  [/language|global|multi-?currency|region/i, "globe"],
  [/setting|custom|configur/i, "settings"],
];

function featureIcon(key: string, title: string): string {
  if (key && key !== "generic") return FEATURE_ICON[key] ?? key;
  return WORD_ICON.find(([re]) => re.test(title))?.[1] ?? "checkCircle";
}

/** "What you get": the Super Admin's feature cards; a product that has none yet
 * shows its key highlights as titles. Each card has an icon (its own key, else
 * one from its words). */
function WhatYouGet({ data }: { data: Data }) {
  const p = data.product;
  const cards = (p.feature_cards ?? []).length > 0 ? (p.feature_cards ?? []) : (p.highlights ?? []).map((h) => ({ title: h, description: "", icon: "" }));
  if (cards.length === 0) return null;
  return (
    <section className={styles.section} aria-labelledby="features-title" id="features">
      <h2 id="features-title" className={styles.sectionTitle}>
        What you get
      </h2>
      <ul className={styles.featureGrid}>
        {cards.map((c) => (
          <li key={c.title} className={styles.featureCard}>
            <span className={styles.featureIcon}>
              <Icon name={featureIcon(c.icon, c.title)} size={18} />
            </span>
            <strong>{c.title}</strong>
            {c.description && <span>{c.description}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The column a plan shows in Compare plans: its price in the chosen period,
 * else its first sellable price (shown with its own period, never relabelled). */
function headlinePrice(plan: Plan, currency: string | null, period: string | null = null) {
  const rows = plan.prices
    .filter((r) => r.amount_minor !== null && SELLABLE.has(r.interval) && (!currency || r.currency === currency))
    .sort((a, b) => (PERIOD_MONTHS[a.interval] ?? 99) - (PERIOD_MONTHS[b.interval] ?? 99));
  return rows.find((r) => r.interval === period) ?? rows[0];
}

/** One column of Compare plans: a plan, or the product's free trial. */
interface CompareColumn {
  key: string;
  name: string;
  hot: boolean;
  /** The plan the signed-in organization holds. */
  current: boolean;
  /** What the column costs: a free trial, a ₹0 plan, or a paid one. */
  cost: "trial" | "free" | "paid";
  price: ReactNode;
  validity: string;
  seats: string;
  /** Whose features and included usage the column shows. */
  plan: Plan;
  setup: string;
}

/** A yes/no feature (the catalog's boolean kind, or every value it has a yes or no). */
function isBooleanRow(row: Data["comparison"][number]): boolean {
  if (row.kind === "boolean" || row.kind === "bool" || row.kind === "flag") return true;
  const values = Object.values(row.values).filter((v) => v !== null && v !== undefined);
  return values.length > 0 && values.every((v) => typeof v === "boolean");
}

/** A tick or a cross, with the words a screen reader says. */
function Mark({ on }: { on: boolean }) {
  return (
    <span className={on ? styles.markYes : styles.markNo}>
      <Icon name={on ? "check" : "x"} size={18} />
      <span className="w360-visually-hidden">{on ? "Included" : "Not included"}</span>
    </span>
  );
}

/** Compare plans: one column per published plan - one, three or ten - plus the
 * free trial when the product offers one (its own length and seats, the trial
 * plan's features), and only the rows that say something about this product. A
 * value the Super Admin did not set is "—", never an invented number; a yes/no
 * feature is a tick or a cross. Included usage: a paid plan without an
 * allowance is "Pay as you use" (the Consumption Wallet, at the rates below),
 * and a free trial's or ₹0 plan's allowance says so - a free column never looks
 * better than a paid one. Plans sold in several periods: a period switch picks
 * the price the headers show (the shortest period first). */
function ComparePlans({ data, held }: { data: Data; held: Held | null }) {
  const p = data.product;
  const plans = data.plans.filter((x) => x.kind === "standard");
  const periods = [
    ...new Set(
      plans
        .filter((x) => x.billing_type !== "free_trial")
        .flatMap((x) => x.prices.filter((r) => r.amount_minor !== null && SELLABLE.has(r.interval) && (!data.currency || r.currency === data.currency)).map((r) => r.interval)),
    ),
  ].sort((a, b) => (PERIOD_MONTHS[a] ?? 99) - (PERIOD_MONTHS[b] ?? 99));
  const [chosen, setPeriod] = useState<string | null>(null);
  const group = useId();
  if (plans.length === 0 || p.status === "coming_soon") return null;
  const period = periods.length > 1 ? (chosen && periods.includes(chosen) ? chosen : periods[0]) : null;
  const trialPlan = p.trial.available ? plans.find((x) => p.trial.plan_codes.includes(x.plan_code)) : undefined;
  const columns: CompareColumn[] = [];
  if (trialPlan) {
    const seats = p.trial.seat_limit ?? trialPlan.included_seats;
    columns.push({
      key: "trial",
      name: "Free trial",
      hot: false,
      current: false,
      cost: "trial",
      price: "Free",
      validity: trialLength(p.trial.duration_days) ?? "—",
      seats: String(seats),
      plan: trialPlan,
      setup: "—",
    });
  }
  for (const plan of plans) {
    const price = headlinePrice(plan, data.currency, period);
    const paid = Boolean(price && (price.amount_minor ?? 0) > 0);
    const renews = paid && plan.renewal_rule !== "none" && plan.renewal_rule !== "manual";
    columns.push({
      key: plan.plan_version_id,
      name: plan.name,
      hot: Boolean(plan.recommended),
      current: Boolean(held && held.planCode === plan.plan_code),
      cost: plan.billing_type === "free_trial" ? "trial" : paid ? "paid" : "free",
      price:
        plan.billing_type === "free_trial" ? (
          "Free trial"
        ) : !price || price.amount_minor === null ? (
          "—"
        ) : price.amount_minor === 0 ? (
          "Free"
        ) : (
          <>
            <strong>{shelfPrice(price.amount_minor, price.currency)}</strong>
            <span>
              {price.model === "per_seat" ? "/user" : ""}/{perLabel(price.interval)}
            </span>
          </>
        ),
      validity:
        plan.billing_type === "free_trial" && plan.trial_days
          ? (trialLength(plan.trial_days) ?? "—")
          : price
            ? `${termLabel(price.interval)}${renews ? ", auto-renews" : ""}`
            : "—",
      seats: `${plan.included_seats}${plan.max_seats && plan.max_seats > plan.included_seats ? ` (up to ${plan.max_seats})` : ""}`,
      plan,
      setup: price?.setup_fee_minor ? shelfPrice(price.setup_fee_minor, price.currency) : "—",
    });
  }
  const meters = [...new Set(plans.flatMap((x) => Object.entries(x.included_usage ?? {}).filter(([, n]) => typeof n === "number" && n > 0).map(([m]) => m)))];
  const anySetup = columns.some((c) => c.setup !== "—");
  const features = data.comparison.filter((row) => row.key !== "seats" && plans.some((x) => row.values[x.plan_version_id] !== undefined && row.values[x.plan_version_id] !== null));
  const columnClass = (c: CompareColumn) => [c.hot ? styles.compareHot : "", c.current ? styles.compareCurrent : ""].filter(Boolean).join(" ") || undefined;
  const cell = (c: CompareColumn, content: ReactNode) => (
    <td key={c.key} className={columnClass(c)}>
      {content}
    </td>
  );
  const allowance = (c: CompareColumn, meter: string): ReactNode => {
    const n = c.plan.included_usage?.[meter];
    if (typeof n === "number" && n > 0) {
      return c.cost === "paid" ? (
        n.toLocaleString("en-IN")
      ) : (
        <>
          {n.toLocaleString("en-IN")}
          <span className={styles.freeNote}>{c.cost === "trial" ? "during the trial" : "free plan"}</span>
        </>
      );
    }
    return c.cost === "paid" ? <span className={styles.payAsYouUse}>Pay as you use</span> : "—";
  };
  return (
    <section className={styles.section} aria-labelledby="compare-title" id="plans">
      <h2 id="compare-title" className={styles.sectionTitle}>
        Compare plans
      </h2>
      <p className={styles.lead}>
        Prices in {data.currency ?? "the Store's currency"}.{data.tax ? ` ${data.tax.description} added at checkout.` : ""}
      </p>
      {period && (
        <div className={styles.periods} role="group" aria-labelledby={`${group}-label`}>
          <span id={`${group}-label`} className="w360-visually-hidden">
            Billing period shown
          </span>
          {periods.map((x) => (
            <button key={x} type="button" className={styles.period} aria-pressed={x === period} onClick={() => setPeriod(x)}>
              {periodLabel(x)}
            </button>
          ))}
        </div>
      )}
      <div className={styles.compareScroll} role="region" aria-label="Plan comparison table, scrolls sideways" tabIndex={0}>
        <table className={styles.compare} style={{ minWidth: `${Math.max(1, columns.length) * 150 + 180}px` }}>
          <thead>
            <tr>
              <th scope="col" className={styles.compareCorner}>
                Plan
              </th>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={columnClass(c)}>
                  <span className={styles.compareName}>
                    {c.name}
                    {c.current && <span className={styles.currentTag}>Current</span>}
                    {c.hot && <span className={styles.popular}>Most popular</span>}
                  </span>
                  <span className={styles.comparePrice}>{c.price}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Validity</th>
              {columns.map((c) => cell(c, c.validity))}
            </tr>
            <tr>
              <th scope="row">Seats included</th>
              {columns.map((c) => cell(c, c.seats))}
            </tr>
            {meters.map((meter) => (
              <tr key={meter}>
                <th scope="row">{METER_LABEL[meter] ?? meter} / month</th>
                {columns.map((c) => cell(c, allowance(c, meter)))}
              </tr>
            ))}
            {features.map((row) => {
              const yesNo = isBooleanRow(row);
              return (
                <tr key={row.key}>
                  <th scope="row">{row.label}</th>
                  {columns.map((c) => {
                    const value = row.values[c.plan.plan_version_id];
                    if (yesNo) return cell(c, <Mark on={value === true} />);
                    return cell(c, value === undefined || value === null || value === false ? "—" : value === true ? <Mark on /> : comparisonCell(row as never, value));
                  })}
                </tr>
              );
            })}
            {anySetup && (
              <tr>
                <th scope="row">One-time set-up fee</th>
                {columns.map((c) => cell(c, c.setup))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {meters.length > 0 && columns.some((c) => c.cost === "paid") && (
        <p className={styles.hint}>Pay as you use: usage beyond a plan&apos;s allowance is charged from your Consumption Wallet, at the rates in force when used.</p>
      )}
      {plans.some((x) => x.description?.trim()) && (
        <details className={styles.planNotes}>
          <summary>
            <span>What each plan includes</span>
            <span className={styles.chevron} aria-hidden="true">
              <Icon name="chevronDown" size={18} />
            </span>
          </summary>
          <div className={styles.planNotesBody}>
            {plans
              .filter((x) => x.description?.trim())
              .map((plan) => (
                <div key={plan.plan_version_id}>
                  <h3>{plan.name}</h3>
                  <MarkdownLite text={plan.description} headingLevel={4} />
                </div>
              ))}
          </div>
        </details>
      )}
    </section>
  );
}

/** Usage beyond what the plans include, at the rates in force (the Store host's own list). */
function UsageRates({ data, preview }: { data: Data; preview: boolean }) {
  const [rates, setRates] = useState<StoreRate[]>([]);
  const currency = data.currency ?? "";
  const surface = useStoreSurface();
  useEffect(() => {
    let live = true;
    if (!currency || preview || surface.kind !== "public") return;
    storeHostApi.recharge(currency).then(
      (r) => live && setRates(r.rates),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [currency, preview, surface.kind]);
  if (rates.length === 0) return null;
  return (
    <details className={styles.planNotes}>
      <summary>
        <span>Usage beyond what plans include</span>
        <span className={styles.chevron} aria-hidden="true">
          <Icon name="chevronDown" size={18} />
        </span>
      </summary>
      <div className={styles.planNotesBody}>
        <p className={styles.hint}>Charged from your Consumption Wallet (AI tokens from AI Credits), at the rates in force when used.</p>
        <table className={styles.rates}>
          <caption className="w360-visually-hidden">Additional usage rates</caption>
          <thead>
            <tr>
              <th scope="col">Service</th>
              <th scope="col">Rate</th>
              <th scope="col">Free each month</th>
            </tr>
          </thead>
          <tbody>
            {rates.map((r) => (
              <tr key={r.meter}>
                <th scope="row">{r.label}</th>
                <td>{rateText(r)}</td>
                <td>{r.included_units > 0 ? r.included_units.toLocaleString() : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** The questions the Super Admin wrote; a product without any shows only answers
 * that follow from its own settings (its trial, its GST, its seats) - nothing invented. */
function faqsOf(data: Data): { question: string; answer: string }[] {
  const p = data.product;
  if ((p.faqs ?? []).length > 0) return p.faqs ?? [];
  const out: { question: string; answer: string }[] = [];
  if (p.trial.available && !p.trial.payment_method_required) {
    out.push({ question: "Do I need a card for the trial?", answer: `No. Start the ${trialAdjective(p.trial.duration_days)}trial free; pay only if you choose a plan.` });
  }
  if (p.trial.available) {
    out.push({
      question: "What happens if I buy a plan during the trial?",
      answer: "Your trial keeps running to its end. The plan you pay for starts the day the trial ends, so you keep every trial day and your data stays as it is.",
    });
  }
  if (data.plans.some((x) => x.max_seats === null || (x.max_seats ?? 0) > x.included_seats || x.prices.some((r) => r.model === "per_seat"))) {
    out.push({ question: "Can I add more seats?", answer: "Yes. Choose more seats at checkout, or add them later from Billing & Subscriptions." });
  }
  if (data.tax && data.currency === "INR") {
    out.push({ question: "Will I get a GST invoice?", answer: `Yes. Every paid order has a GST invoice in your account (${data.tax.description}). Add your GSTIN at checkout to claim input tax credit.` });
  }
  return out;
}

function Faqs({ data }: { data: Data }) {
  const items = faqsOf(data);
  if (items.length === 0) return null;
  return (
    <section className={styles.section} aria-labelledby="faq-title" id="faq">
      <h2 id="faq-title" className={styles.sectionTitle}>
        Questions before you buy
      </h2>
      {/* Each question is the whole row: a <summary> (a button to assistive
          technology) at least 48px tall, with a chevron that turns when open. */}
      <div className={styles.faqs}>
        {items.map((f, i) => (
          <details key={f.question} className={styles.faq} open={i === 0}>
            <summary>
              <span>{f.question}</span>
              <span className={styles.chevron} aria-hidden="true">
                <Icon name="chevronDown" size={18} />
              </span>
            </summary>
            <div className={styles.faqAnswer}>
              <MarkdownLite text={f.answer} headingLevel={4} />
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}

/** How the product is reached: the web application when it has one, and each
 * official app-store link the Super Admin entered (https only) - nothing else. */
function Availability({ data }: { data: Data }) {
  const access = data.product.access;
  const links = access?.apps ?? {};
  const apps = APP_ORDER.flatMap((platform) => {
    const url = links[platform];
    return typeof url === "string" && url.startsWith("https://") ? [{ platform, url }] : [];
  });
  const web = access?.web === true;
  if (!web && apps.length === 0) return null;
  return (
    <section id="apps" className={styles.section} aria-labelledby="apps-title">
      <h2 id="apps-title" className={styles.sectionTitle}>
        Platform availability
      </h2>
      <ul className={styles.appList}>
        {web && (
          <li>
            <Icon name="browser" size={20} />
            <span>
              <strong>Web application</strong>
              <span>Opens from My Products with your WorkEasy360 sign-in, in any modern browser.</span>
            </span>
          </li>
        )}
        {apps.map(({ platform, url }) => (
          <li key={platform}>
            <Icon name={APP_LABEL[platform].icon} size={20} />
            <span>
              <strong>{APP_LABEL[platform].label}</strong>
              <a href={url} rel="noopener noreferrer" target="_blank" className={`${shell.secondary} ${styles.linkButton}`}>
                <Icon name="download" size={16} /> Get the official app
                <span className="w360-visually-hidden"> for {APP_LABEL[platform].label} (opens in a new tab)</span>
                <Icon name="external" size={14} />
              </a>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the product connects to, as the Super Admin listed it - nothing when none. */
function Integrations({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className={styles.tickGroup}>
      <h3>Integrations</h3>
      <ul className={styles.integrations} aria-label="Integrations">
        {items.map((name) => (
          <li key={name}>
            <Icon name="puzzle" size={15} /> {name}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Customers' words and the average rating - only what the server sent. No
 * testimonials and no ratings: no section at all (never a placeholder quote). */
function Testimonials({ data }: { data: Data }) {
  const p = data.product;
  const quotes = (p.testimonials ?? []).filter((t) => t.quote?.trim() && t.name?.trim());
  const rating = p.rating && p.rating.count > 0 && p.rating.average > 0 ? p.rating : null;
  if (quotes.length === 0 && !rating) return null;
  return (
    <section className={styles.section} aria-labelledby="reviews-title" id="reviews">
      <h2 id="reviews-title" className={styles.sectionTitle}>
        What customers say
      </h2>
      {rating && (
        <p className={styles.rating}>
          <strong>{rating.average.toFixed(1)}</strong>
          <span>
            out of 5 · {rating.count.toLocaleString("en-IN")} rating{rating.count === 1 ? "" : "s"}
          </span>
        </p>
      )}
      {quotes.length > 0 && (
        <ul className={styles.testimonials}>
          {quotes.map((t) => (
            <li key={`${t.name}-${t.quote.slice(0, 24)}`}>
              <figure>
                <blockquote>{t.quote}</blockquote>
                <figcaption>
                  <strong>{t.name}</strong>
                  {(t.role || t.company) && <span>{[t.role, t.company].filter(Boolean).join(", ")}</span>}
                </figcaption>
              </figure>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The product page as a route: the public Store's (by slug) or the User Admin
 * Store's (by product code) - the surface knows which endpoint to ask. */
export function ProductDetailsScreen({ slug, code }: { slug?: string; code?: string }) {
  const surface = useStoreSurface();
  const key = slug ?? code ?? "";
  const [load] = useLoad(() => surface.loadProduct(key, code ?? key), [key, surface]);
  return (
    <div className={shell.container}>
      <LoadGate load={load} what="this product">
        {(data: Data) => <StoreProductPage data={data} />}
      </LoadGate>
    </div>
  );
}

/** The product page itself - the Store's (`ProductDetailsScreen`), or the Super
 * Admin's preview of it (`preview`): the same page, but nothing to buy (the
 * buttons are drawn, disabled), no related products, inert breadcrumbs, the
 * tab's title left alone and no request of its own. */
export function StoreProductPage({ data, preview: previewProp = false }: { data: PublicStoreProductPage & { preview?: boolean }; preview?: boolean }) {
  const preview = previewProp || data.preview === true;
  const surface = useStoreSurface();
  const p = data.product;
  const soon = p.status === "coming_soon";
  const [selected, setSelected] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [viewing, setViewing] = useState<number | null>(null);
  const buy = usePurchase(data, preview, selected, qty);
  const narrow = useNarrow();
  const bar = narrow && !preview && !soon && Boolean(buy.href) && !buy.isCurrent && !buy.waiting;
  const screenshots = useMemo(() => {
    const shots = p.screenshots ?? [];
    // No screenshot and no video: the banner is the one picture there is.
    return shots.length === 0 && !p.video && p.banner ? [p.banner] : shots;
  }, [p.screenshots, p.video, p.banner]);
  const about = p.description?.trim() ? p.description : "";
  const integrations = (p.integrations ?? []).filter((x) => typeof x === "string" && x.trim());
  const web = p.access?.web === true;
  const facts = [
    web ? "Works in any browser" : null,
    p.trial.available && !p.trial.payment_method_required ? "No card needed for trial" : null,
    data.tax && data.currency === "INR" ? "GST invoice included" : null,
    p.refund_days ? `${p.refund_days}-day refund window` : null,
  ].filter((x): x is string => Boolean(x));

  useEffect(() => {
    if (!preview && surface.kind === "public") document.title = `${p.title} - WorkEasy360 Store`;
  }, [p.title, preview, surface.kind]);
  // Inside User Admin the console's own form, "WorkEasy Projects · WorkEasy360"
  // (QA BUG-008: the in-app product page kept the generic "WorkEasy360").
  usePageTitle(!preview && surface.kind === "console" ? p.title : null);

  // "#plans" (a card's Buy Now): bring the purchase panel into view.
  useEffect(() => {
    if (preview || typeof window === "undefined" || window.location.hash !== "#plans") return;
    document.getElementById("buy")?.scrollIntoView?.({ behavior: scrollBehavior(), block: "start" });
  }, [preview]);

  const crumbs = (
    <nav aria-label="Breadcrumb" className={shell.crumbs}>
      <ol>
        <li>{preview ? <span>Store</span> : <Link href={surface.paths.home}>Store</Link>}</li>
        {p.category && (
          <li>{preview ? <span>{p.category}</span> : <Link href={surface.paths.products(`category=${encodeURIComponent(p.category)}`)}>{p.category}</Link>}</li>
        )}
        <li aria-current="page">{p.title}</li>
      </ol>
    </nav>
  );

  return (
    <div className={styles.page} data-preview={preview || undefined} data-bar={bar || undefined}>
      {crumbs}
      <div className={styles.layout}>
        <header className={styles.head}>
          <ProductTile code={p.code} logo={p.logo?.url ?? null} icon={tileIcon(p)} size={60} />
          <div className={styles.headText}>
            <ul className={styles.chips} aria-label={`About ${p.title}`}>
              {p.category && <li className={styles.chipCategory}>{p.category}</li>}
              {soon && <li className={styles.chipSoon}>Coming Soon</li>}
              {!soon && p.trial.available && <li className={styles.chipTrial}>Free {trialAdjective(p.trial.duration_days)}trial</li>}
              {!soon && p.status === "owned" && <li className={styles.chipCategory}>Your organization has it</li>}
              {!soon && p.status === "trial" && <li className={styles.chipCategory}>Trial active</li>}
            </ul>
            <h1 className={styles.title}>{p.title}</h1>
          </div>
          {(p.summary || p.tagline) && <p className={styles.summaryText}>{p.summary || p.tagline}</p>}
          {facts.length > 0 && (
            <ul className={styles.facts}>
              {facts.map((f) => (
                <li key={f}>
                  <Icon name="check" size={15} /> {f}
                </li>
              ))}
            </ul>
          )}
        </header>

        <div className={styles.side} id="buy">
          <PurchasePanel data={data} preview={preview} buy={buy} setSelected={setSelected} setQty={setQty} />
        </div>

        <div className={styles.main}>
          <MediaGallery title={p.title} icon={p.icon} logo={p.logo?.url ?? null} video={p.video ?? null} images={screenshots} code={p.code} onZoom={setViewing} />
          {p.video && (p.video.title || p.video.description) && (
            <p className={styles.hint}>
              {p.video.title && <strong>{p.video.title}. </strong>}
              {p.video.description}
            </p>
          )}
          <WhatYouGet data={data} />
          {(about || (p.benefits ?? []).length > 0 || (p.use_cases ?? []).length > 0 || integrations.length > 0) && (
            <section className={styles.section} aria-labelledby="overview-title" id="overview">
              <h2 id="overview-title" className={styles.sectionTitle}>
                Overview
              </h2>
              {about && (
                <div className={styles.about}>
                  <MarkdownLite text={about} headingLevel={3} />
                </div>
              )}
              {[
                { title: "Benefits", items: p.benefits ?? [] },
                { title: "Use cases", items: p.use_cases ?? [] },
              ]
                .filter((g) => g.items.length > 0)
                .map((g) => (
                  <div key={g.title} className={styles.tickGroup}>
                    <h3>{g.title}</h3>
                    <ul className={styles.ticks}>
                      {g.items.map((item) => (
                        <li key={item}>
                          <Icon name="check" size={15} /> {item}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              <Integrations items={integrations} />
            </section>
          )}
          <Testimonials data={data} />
          <ComparePlans data={data} held={buy.held} />
          <UsageRates data={data} preview={preview} />
          <Faqs data={data} />
          <Availability data={data} />
          {((p.setup_requirements ?? []).length > 0 || p.documentation_url || p.support_url) && (
            <section className={styles.section} aria-labelledby="setup-title">
              <h2 id="setup-title" className={styles.sectionTitle}>
                Before you start
              </h2>
              {(p.setup_requirements ?? []).length > 0 && (
                <ul className={styles.ticks}>
                  {(p.setup_requirements ?? []).map((item) => (
                    <li key={item}>
                      <Icon name="check" size={15} /> {item}
                    </li>
                  ))}
                </ul>
              )}
              {(p.documentation_url || p.support_url) && (
                <p className={styles.docLinks}>
                  {p.documentation_url && (
                    <a href={p.documentation_url} rel="noopener noreferrer" target="_blank" className={`${shell.secondary} ${styles.linkButton}`}>
                      <Icon name="book" size={16} /> Documentation
                      <span className="w360-visually-hidden"> (opens in a new tab)</span>
                      <Icon name="external" size={14} />
                    </a>
                  )}
                  {p.support_url && (
                    <a href={p.support_url} rel="noopener noreferrer" target="_blank" className={`${shell.secondary} ${styles.linkButton}`}>
                      <Icon name="headset" size={16} /> Product support
                      <span className="w360-visually-hidden"> (opens in a new tab)</span>
                      <Icon name="external" size={14} />
                    </a>
                  )}
                </p>
              )}
            </section>
          )}
        </div>
      </div>

      {!preview && data.related.length > 0 && (
        <section className={styles.section} aria-labelledby="related-title">
          <h2 id="related-title" className={styles.sectionTitle}>
            Related products
          </h2>
          <ul className={styles.related}>
            {data.related.map((r) => (
              <ProductCard
                key={r.code}
                card={{
                  ...r,
                  tagline: r.summary,
                  status: "available",
                  ribbon: null,
                  yearly_deal: null,
                  plans: [],
                  plan_types: [],
                  trial_days: null,
                  logo_url: null,
                  banner_url: null,
                  description: "",
                  marketing_url: "",
                  availability: "available",
                  features: [],
                  starting_price: null,
                  trial: { available: false, duration_days: null, seat_limit: null, payment_method_required: false, plan_codes: [] },
                }}
              />
            ))}
          </ul>
        </section>
      )}
      {bar && <BuyBar data={data} buy={buy} />}
      {viewing !== null && screenshots.length > 0 && <Lightbox title={p.title} images={screenshots} start={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

export { taxNote };
