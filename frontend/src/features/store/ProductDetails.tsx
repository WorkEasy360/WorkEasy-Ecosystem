"use client";

import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Icon } from "@/components/sidebar/icons";
import type { PublicStoreProductPage, PublicTax } from "@/lib/api/public";
import { storeHostApi, type StoreRate } from "@/lib/api/storeHost";
import { LoadGate, useLoad } from "@/features/controlplane/ui";
import { MarkdownLite } from "@/features/console/MarkdownLite";
import { comparisonCell } from "@/features/storefront/PlanComparison";
import { shelfPrice, taxNote } from "@/features/storefront/StoreBrowser";
import { useStoreAccount } from "./account";
import { PERIOD_LABEL, PERIOD_MONTHS, PERIOD_TERM, perLabel, periodLabel, termLabel, trialAdjective, trialLength } from "./format";
import { MediaGallery } from "./Gallery";
import { Lightbox } from "./Lightbox";
import { ProductCard, ProductTile, tileIcon } from "./ProductCard";
import { AccessActions, useProductAccess } from "./productAccess";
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

/** A link - or, in a preview, the same-looking button that does nothing. */
function Action({ preview, href, primary = false, children, label }: { preview: boolean; href: string; primary?: boolean; children: ReactNode; label?: string }) {
  const className = `${primary ? shell.primary : shell.secondary} ${styles.wide}`;
  if (preview) {
    return (
      <button type="button" className={className} disabled aria-disabled="true">
        {children}
      </button>
    );
  }
  return (
    <Link href={href} className={className} aria-label={label}>
      {children}
    </Link>
  );
}

function PurchasePanel({ data, preview, selected, setSelected }: { data: Data; preview: boolean; selected: string | null; setSelected: (key: string) => void }) {
  const p = data.product;
  const surface = useStoreSurface();
  const account = useStoreAccount();
  const access = useProductAccess();
  const current = access.products[p.code];
  const soon = p.status === "coming_soon";
  const ids = { options: useId(), qty: useId() };
  const [qty, setQty] = useState(1);
  const [methods, setMethods] = useState<string[] | null>(null);
  // A signed-in customer whose organization holds the product, or has had its
  // trial: no trial option (the server would refuse it).
  const trialOpen = !current || current.action === "start_trial";
  const options = planOptions(data).filter((o) => o.kind !== "trial" || trialOpen);
  const option = options.find((o) => o.key === selected) ?? defaultOption(options);
  const row = option?.row ?? null;
  const perSeat = row?.model === "per_seat";
  const seats = perSeat ? qty : 1;
  const amount = row ? row.amount_minor * seats : 0;
  const list = row?.list_amount_minor != null && row.list_amount_minor > row.amount_minor ? row.list_amount_minor * seats : null;
  const setup = row?.setup_fee_minor ?? 0;
  const tax = row ? taxOn(data.tax, row.currency, amount + setup) : 0;
  const currency = row?.currency ?? data.currency ?? "INR";
  const held = current?.action === "open" || current?.action === "setting_up" || current?.action === "retry_setup";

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

  // The one action for the chosen option. The trial goes to the trial checkout
  // (it signs in or creates the account, then starts at once); a plan to the
  // checkout with identifiers only. A held product says what buying does now.
  let label = "Continue to checkout";
  let href = "";
  if (option?.kind === "trial" && option.plan) {
    label = "Start free trial";
    href = surface.paths.trial(p.code, option.plan.plan_code);
  } else if (option?.plan && row) {
    href = surface.paths.checkout({ plan: option.plan.plan_version_id, interval: row.interval, quantity: seats });
    if (current?.upgrade_available) label = "Upgrade - continue to checkout";
    else if (current?.change_plan_available) label = "Change plan - continue to checkout";
    else if (option.free) label = "Get started free";
  }
  const currentPlan = current?.current_plan_code ?? p.held_plan_code ?? null;
  const isCurrent = Boolean(option?.plan && currentPlan === option.plan.plan_code && current?.current_interval === row?.interval && !current?.scheduled);
  const waiting = Boolean(current?.scheduled);

  return (
    <aside className={`${shell.card} ${styles.panel}`} aria-label={`Buy ${p.title}`}>
      {!preview && account.status === "signed_in" && (held || current?.action === "renew" || current?.action === "ask_owner") && (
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
                <label key={o.key} htmlFor={id} className={styles.option} data-selected={o.key === option?.key || undefined}>
                  <input id={id} type="radio" name={ids.options} checked={o.key === option?.key} onChange={() => setSelected(o.key)} />
                  <span className={styles.optionText}>
                    <strong>
                      {o.title}
                      {o.plan?.recommended && o.kind === "plan" && <span className={styles.popular}>Popular</span>}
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

      {option?.plan && row && perSeat && (
        <div className={styles.qtyRow}>
          <label htmlFor={ids.qty}>Users / seats</label>
          <div className={styles.stepper}>
            <button type="button" aria-label="Fewer seats" disabled={qty <= 1} onClick={() => setQty((n) => Math.max(1, n - 1))}>
              −
            </button>
            <input
              id={ids.qty}
              type="number"
              inputMode="numeric"
              min={1}
              max={option.plan.max_seats ?? 999}
              value={qty}
              onChange={(e) => setQty(Math.max(1, Math.min(option.plan?.max_seats ?? 999, Math.trunc(Number(e.target.value) || 1))))}
            />
            <button type="button" aria-label="More seats" disabled={qty >= (option.plan.max_seats ?? 999)} onClick={() => setQty((n) => n + 1)}>
              +
            </button>
          </div>
        </div>
      )}

      {option && (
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
        ) : isCurrent ? (
          <p className={styles.hint}>This is your current plan. Choose another plan or period to change it.</p>
        ) : waiting ? (
          <p className={styles.hint}>A new plan is already paid for and starts when your current one ends.</p>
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

/** A feature card's icon key (the catalog's own set) as one of ours; none set is a tick. */
const FEATURE_ICON: Record<string, string> = { customers: "users", board: "layers", cog: "settings", generic: "check" };
function featureIcon(key: string): string {
  return FEATURE_ICON[key] ?? (key || "check");
}

/** "What you get": the Super Admin's feature cards; a product that has none yet
 * shows its key highlights as titles. */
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
              <Icon name={featureIcon(c.icon)} size={16} />
            </span>
            <strong>{c.title}</strong>
            {c.description && <span>{c.description}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The column a plan shows in Compare plans: its first sellable price. */
function headlinePrice(plan: Plan, currency: string | null) {
  return plan.prices
    .filter((r) => r.amount_minor !== null && SELLABLE.has(r.interval) && (!currency || r.currency === currency))
    .sort((a, b) => (PERIOD_MONTHS[a.interval] ?? 99) - (PERIOD_MONTHS[b.interval] ?? 99))[0];
}

/** One column of Compare plans: a plan, or the product's free trial. */
interface CompareColumn {
  key: string;
  name: string;
  hot: boolean;
  price: ReactNode;
  validity: string;
  seats: string;
  /** Whose features and included usage the column shows. */
  plan: Plan;
  setup: string;
}

/** Compare plans: one column per published plan - one, three or ten - plus the
 * free trial when the product offers one (its own length and seats, the trial
 * plan's features), and only the rows that say something about this product. A
 * value the Super Admin did not set is "—", never an invented number. */
function ComparePlans({ data }: { data: Data }) {
  const p = data.product;
  const plans = data.plans.filter((x) => x.kind === "standard");
  if (plans.length === 0 || p.status === "coming_soon") return null;
  const trialPlan = p.trial.available ? plans.find((x) => p.trial.plan_codes.includes(x.plan_code)) : undefined;
  const columns: CompareColumn[] = [];
  if (trialPlan) {
    const seats = p.trial.seat_limit ?? trialPlan.included_seats;
    columns.push({
      key: "trial",
      name: "Free trial",
      hot: false,
      price: "Free",
      validity: trialLength(p.trial.duration_days) ?? "—",
      seats: String(seats),
      plan: trialPlan,
      setup: "—",
    });
  }
  for (const plan of plans) {
    const price = headlinePrice(plan, data.currency);
    const paid = Boolean(price && (price.amount_minor ?? 0) > 0);
    const renews = paid && plan.renewal_rule !== "none" && plan.renewal_rule !== "manual";
    columns.push({
      key: plan.plan_version_id,
      name: plan.name,
      hot: Boolean(plan.recommended),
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
  const cell = (c: CompareColumn, content: ReactNode) => (
    <td key={c.key} className={c.hot ? styles.compareHot : undefined}>
      {content}
    </td>
  );
  return (
    <section className={styles.section} aria-labelledby="compare-title" id="plans">
      <h2 id="compare-title" className={styles.sectionTitle}>
        Compare plans
      </h2>
      <p className={styles.lead}>
        Prices in {data.currency ?? "the Store's currency"}.{data.tax ? ` ${data.tax.description} added at checkout.` : ""}
      </p>
      <div className={styles.compareScroll} role="region" aria-label="Plan comparison table, scrolls sideways" tabIndex={0}>
        <table className={styles.compare} style={{ minWidth: `${Math.max(1, columns.length) * 150 + 180}px` }}>
          <thead>
            <tr>
              <th scope="col" className={styles.compareCorner}>
                Plan
              </th>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={c.hot ? styles.compareHot : undefined}>
                  <span className={styles.compareName}>
                    {c.name}
                    {c.hot && <span className={styles.popular}>Popular</span>}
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
                {columns.map((c) => {
                  const n = c.plan.included_usage?.[meter];
                  return cell(c, typeof n === "number" && n > 0 ? n.toLocaleString("en-IN") : "—");
                })}
              </tr>
            ))}
            {features.map((row) => (
              <tr key={row.key}>
                <th scope="row">{row.label}</th>
                {columns.map((c) => {
                  const value = row.values[c.plan.plan_version_id];
                  return cell(c, value === undefined || value === null || value === false ? "—" : value === true ? "Included" : comparisonCell(row as never, value));
                })}
              </tr>
            ))}
            {anySetup && (
              <tr>
                <th scope="row">One-time set-up fee</th>
                {columns.map((c) => cell(c, c.setup))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {plans.some((x) => x.description?.trim()) && (
        <details className={styles.planNotes}>
          <summary>What each plan includes</summary>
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
      <summary>Usage beyond what plans include</summary>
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
      <div className={styles.faqs}>
        {items.map((f, i) => (
          <details key={f.question} className={styles.faq} open={i === 0}>
            <summary>{f.question}</summary>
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
              <a href={url} rel="noopener noreferrer" target="_blank">
                Get the official app <Icon name="external" size={14} />
              </a>
            </span>
          </li>
        ))}
      </ul>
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
  const [viewing, setViewing] = useState<number | null>(null);
  const screenshots = useMemo(() => {
    const shots = p.screenshots ?? [];
    // No screenshot and no video: the banner is the one picture there is.
    return shots.length === 0 && !p.video && p.banner ? [p.banner] : shots;
  }, [p.screenshots, p.video, p.banner]);
  const about = p.description?.trim() ? p.description : "";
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
    <div className={styles.page} data-preview={preview || undefined}>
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
          <PurchasePanel data={data} preview={preview} selected={selected} setSelected={setSelected} />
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
          {(about || (p.benefits ?? []).length > 0 || (p.use_cases ?? []).length > 0) && (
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
            </section>
          )}
          <ComparePlans data={data} />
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
              <p className={styles.docLinks}>
                {p.documentation_url && (
                  <a href={p.documentation_url} rel="noopener noreferrer" target="_blank">
                    <Icon name="book" size={16} /> Documentation
                  </a>
                )}
                {p.support_url && (
                  <a href={p.support_url} rel="noopener noreferrer" target="_blank">
                    <Icon name="headset" size={16} /> Product support
                  </a>
                )}
              </p>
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
      {viewing !== null && screenshots.length > 0 && <Lightbox title={p.title} images={screenshots} start={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

export { taxNote };
