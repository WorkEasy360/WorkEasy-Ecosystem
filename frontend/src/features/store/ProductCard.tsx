"use client";

import { useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/sidebar/icons";
import type { PublicStoreCard } from "@/lib/api/public";
import { shelfPrice, taxNote } from "@/features/storefront/StoreBrowser";
import { perLabel, trialAdjective } from "./format";
import { AccessActions, useProductAccess } from "./productAccess";
import { useStorePaths } from "./surface";
import styles from "./StorePages.module.css";
import card from "./ProductCard.module.css";
import shell from "./Store.module.css";

/**
 * One product on the Store's shelf - the compact card of the Store redesign
 * (2026-11-30): icon, name, one optional badge, a two-line description, at most
 * two tags, the starting price with its period and GST, and two buttons side by
 * side - the product's one primary action and View Details. Everything longer
 * (features, plans, setup) is on the product page.
 *
 * Every value is the server's (`GET public/store`); nothing here prices
 * anything. The primary action is the server's access decision once the
 * customer is signed in; for a visitor it is Try Free / Start Free / Buy Now from
 * what the public catalog offers - the checkout signs in and checks again.
 */

/** Which icon a product tile shows: the Product Manager's icon key where it maps
 * to one of ours, else one picked from the category's words. */
const ICON_FOR: [RegExp, string][] = [
  [/crm|sales|lead|customer/i, "users"],
  [/help ?desk|support|ticket/i, "headset"],
  [/appointment|booking|schedul/i, "calendar"],
  [/book|account|invoice|financ|bill/i, "receipt"],
  [/project|task|operat/i, "layers"],
  [/\blms\b|learn|course|training/i, "book"],
  [/market|campaign/i, "megaphone"],
  [/\bhr|people|attendance|payroll/i, "users"],
  [/\bai\b|bot|gpt|intelligen/i, "sparkles"],
  [/chat|whatsapp|messag|communicat/i, "chat"],
];

export function tileIcon(item: { icon?: string; category?: string; name?: string; title?: string }): string {
  const words = `${item.icon ?? ""} ${item.category ?? ""} ${item.name ?? ""} ${item.title ?? ""}`;
  for (const [re, icon] of ICON_FOR) if (re.test(words)) return icon;
  return "box";
}

/** The card accents (the Super Admin's choice, `catalog.domain.ACCENTS`). */
export const ACCENTS = ["green", "blue", "purple", "orange", "sky", "pink", "teal"] as const;
export type Accent = (typeof ACCENTS)[number];

/** Design defaults when the Super Admin left the accent automatic: picked from
 * the product's own words - never tied to a product code - else from a hash of
 * its code, so every product keeps one colour. */
const ACCENT_FOR: [RegExp, Accent][] = [
  [/crm|sales|lead/i, "green"],
  [/help ?desk|support|ticket/i, "orange"],
  [/appointment|booking|schedul/i, "pink"],
  [/\blms\b|learn|course|training|educat/i, "sky"],
  [/\bhrms?\b|people|payroll|attendance/i, "teal"],
  [/project|task|operat/i, "purple"],
  [/book|account|invoice|financ|bill/i, "blue"],
];

function hashOf(text: string): number {
  let hash = 2166136261;
  for (const ch of text) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  return hash;
}

export function accentOf(item: { code: string; accent?: string; category?: string; name?: string; title?: string }): Accent {
  if (item.accent && (ACCENTS as readonly string[]).includes(item.accent)) return item.accent as Accent;
  const words = `${item.category ?? ""} ${item.name ?? ""} ${item.title ?? ""}`;
  for (const [re, accent] of ACCENT_FOR) if (re.test(words)) return accent;
  return ACCENTS[hashOf(item.code) % ACCENTS.length];
}

const TONES = ["toneGreen", "tonePurple", "toneBlue", "toneOrange", "toneTeal"] as const;

/** A colour for a product's tile elsewhere in the Store (checkout, product
 * page), from its code (FNV-1a), never from the server. */
export function toneOf(code: string): (typeof TONES)[number] {
  return TONES[hashOf(code) % TONES.length];
}

/** The widest a logo's box grows, as a multiple of its height: on a product
 * page's header, and on a card, where the name and a badge share the row. */
export const MAX_LOGO_RATIO = 2.4;
export const MAX_CARD_LOGO_RATIO = 1.8;

/** The uploaded logo, shown whatever its shape (2026-12-02: the Store showed
 * category icons instead of wide logos): a wide wordmark gets a wider box, up
 * to {@link MAX_LOGO_RATIO}, instead of being replaced. `null` once the image
 * fails to load, so the caller draws its icon. */
function useLogo(url: string | null | undefined, size: number, maxRatio = MAX_LOGO_RATIO) {
  const [broken, setBroken] = useState(false);
  const [ratio, setRatio] = useState(1);
  const src = url && !broken ? url : null;
  const width = src ? Math.round(size * Math.min(Math.max(ratio, 1), maxRatio)) : size;
  const img = src ? (
    // eslint-disable-next-line @next/next/no-img-element -- a same-origin listing image
    <img
      src={src}
      alt=""
      width={width}
      height={size}
      decoding="async"
      onLoad={(e) => {
        const el = e.currentTarget;
        if (el.naturalHeight > 0) setRatio(el.naturalWidth / el.naturalHeight);
      }}
      onError={() => setBroken(true)}
    />
  ) : null;
  return { img, width };
}

export function ProductTile({ code, logo, icon, size = 56 }: { code: string; logo: string | null; icon: string; size?: number }) {
  const shown = useLogo(logo, size);
  return (
    <span className={`${styles.tile} ${styles[toneOf(code)]}`} style={{ width: shown.width, height: size }} aria-hidden="true">
      {shown.img ?? <Icon name={icon} size={Math.round(size * 0.5)} />}
    </span>
  );
}

/** The card's icon: the product's uploaded logo whenever it has one, else its
 * icon on the accent tint. */
export function CardIcon({ item, accent, size = 44 }: { item: Pick<PublicStoreCard, "logo_url" | "icon" | "category" | "name" | "title">; accent: Accent; size?: number }) {
  const shown = useLogo(item.logo_url, size, MAX_CARD_LOGO_RATIO);
  return (
    <span className={`${card.icon} ${card[accent]}`} style={{ width: shown.width, height: size }} aria-hidden="true">
      {shown.img ?? <Icon name={tileIcon(item)} size={Math.round(size * 0.5)} />}
    </span>
  );
}

/** "From ₹9,999/year + GST": the server's own "from" price (ADR-080: the
 * cheapest *paid* plan at its real period - never a free trial, never a made-up
 * "/month"), per seat when that plan is priced per seat. A free plan is its own
 * label ("Free"), never "₹0". Both Stores show exactly this. */
export function startingPrice(item: Pick<PublicStoreCard, "price" | "plans">): { amount: string; per: string; tax: string } | null {
  const price = item.price;
  if (!price || price.amount_minor <= 0) return null;
  const plan = (item.plans ?? []).find((x) => x.name === price.plan_name);
  const row = plan?.prices.find((x) => x.interval === price.interval);
  const period = perLabel(price.interval);
  return {
    amount: shelfPrice(price.amount_minor, price.currency),
    per: row?.model === "per_seat" ? `/user/${period}` : `/${period}`,
    tax: taxNote(price.currency),
  };
}

const CHECKOUT_INTERVALS = ["monthly", "quarterly", "semi_annual", "annual", "biennial", "triennial"];

/** The product's no-cost standard plan on sale, as a checkout link's
 * identifiers (the checkout prices it again). */
export function freePlanOf(item: Pick<PublicStoreCard, "plans" | "status">): { plan: string; interval: string } | null {
  if (item.status !== "available") return null;
  for (const plan of item.plans ?? []) {
    if (plan.kind !== "standard" || plan.billing_type === "free_trial") continue;
    const row = plan.prices.find((x) => x.amount_minor === 0 && CHECKOUT_INTERVALS.includes(x.interval));
    if (row) return { plan: plan.plan_version_id, interval: row.interval };
  }
  return null;
}

/** Free plan or trial, only where the server says so. */
export function freeOffers(item: Pick<PublicStoreCard, "plans" | "trial" | "status">): string[] {
  if (item.status !== "available") return [];
  const offers: string[] = [];
  if (item.plans?.some((p) => p.prices.some((x) => x.amount_minor === 0))) offers.push("Free plan");
  if (item.trial?.available) offers.push(item.trial.duration_days ? `${item.trial.duration_days}-day free trial` : "Free trial");
  return offers;
}

/** The one badge a card shows: the Super Admin's own flags, most telling first. */
const BADGES: [string, string][] = [
  ["best_seller", "Best Seller"],
  ["popular", "Popular"],
  ["featured", "Featured"],
  ["new", "New"],
  ["teams", "Best for Teams"],
];

export function badgeOf(item: Pick<PublicStoreCard, "badges" | "status">): string | null {
  if (item.status === "coming_soon") return "Coming Soon";
  const badges = item.badges ?? [];
  return BADGES.find(([key]) => badges.includes(key))?.[1] ?? null;
}

/** At most two tags: the category, then the Super Admin's own tags. */
export function tagsOf(item: Pick<PublicStoreCard, "category" | "tags" | "subcategory">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [item.category, ...(item.tags ?? []), item.subcategory ?? ""]) {
    const tag = (raw ?? "").trim();
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length === 2) break;
  }
  return out;
}

export function ProductCard({ card: item }: { card: PublicStoreCard & { highlights?: string[] } }) {
  const soon = item.status === "coming_soon";
  const price = startingPrice(item);
  const free = freePlanOf(item);
  const accent = accentOf(item);
  const badge = badgeOf(item);
  const paths = useStorePaths();
  const href = paths.product(item.slug, item.code);
  const tags = tagsOf(item);
  const trial = !soon && item.trial?.available ? trialAdjective(item.trial.duration_days) : null;
  return (
    <li className={`${card.card} ${card[accent]}`}>
      <div className={card.head}>
        <CardIcon item={item} accent={accent} />
        <h3 className={card.title}>
          <Link href={href} className={card.titleLink}>
            {item.title}
          </Link>
        </h3>
        {badge && <span className={`${card.badge} ${soon ? card.badgeSoon : ""}`}>{badge}</span>}
      </div>
      <p className={card.summary}>{item.summary || item.tagline}</p>
      {tags.length > 0 && (
        <ul className={card.tags} aria-label={`${item.title} categories`}>
          {tags.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      <p className={card.price}>
        {soon ? (
          <span className={card.priceNote}>Not on sale yet</span>
        ) : price ? (
          <>
            <span className={card.priceNote}>From</span> <strong>{price.amount}</strong>
            <span className={card.per}>{price.per}</span> {price.tax && <span className={card.priceNote}>{price.tax}</span>}
          </>
        ) : free ? (
          <strong>Free</strong>
        ) : (
          <span className={card.priceNote}>Pricing on request</span>
        )}
      </p>
      {trial !== null && (
        <p className={card.trialLine}>
          <Icon name="sparkles" size={14} /> {trial ? `${trial}free trial` : "Free trial"}
        </p>
      )}
      <div className={card.actions}>
        <div className={card.primary}>
          {soon ? (
            <span className={`${shell.primary} ${card.disabled}`} aria-disabled="true">
              Coming Soon
            </span>
          ) : (
            <CardAction item={item} href={href} free={free} />
          )}
        </div>
        <Link href={href} className={`${shell.secondary} ${card.details}`} aria-label={`View details: ${item.title}`}>
          View Details
        </Link>
      </div>
    </li>
  );
}

/** The card's primary action: the server's access answer once the customer is
 * signed in (Sign In, Try Free, Start Free, Buy Now, Renew Plan, Setting Up,
 * Retry Setup); for a visitor, Try Free where the product has a trial, Start
 * Free where it has a free plan, else Buy Now. */
function CardAction({ item, href, free }: { item: PublicStoreCard; href: string; free: { plan: string; interval: string } | null }) {
  const access = useProductAccess();
  const trialPlan = item.trial?.available ? (item.trial.plan_codes?.[0] ?? null) : null;
  const known = access.products[item.code] !== undefined;
  if (!known && !trialPlan && !free && access.status !== "loading") {
    return (
      <Link href={`${href}#plans`} className={shell.primary} aria-label={`Buy Now: ${item.title}`}>
        Buy Now
      </Link>
    );
  }
  return (
    <AccessActions
      code={item.code}
      title={item.title}
      productSlug={item.slug}
      trialPlan={trialPlan}
      trialDays={item.trial?.duration_days ?? null}
      freePlan={free}
      buyHref={`${href}#plans`}
      compact
    />
  );
}
