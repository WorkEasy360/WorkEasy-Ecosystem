/**
 * The one-page Product Publisher's form (ADR-068): what the page holds, how it
 * is checked, and the request it becomes. Pure functions - the page component
 * renders and the server decides; these only shape what was typed.
 *
 * Money is typed as text and converted with `toMinor` (integers only); a
 * percentage with `toBasisPoints`. Nothing here applies a rate to an amount.
 */

import { toBasisPoints, toMajor, toMinor, formatBasisPoints } from "@/features/controlplane/amounts";
import type { PublisherBootstrap, PublisherPlanRow, PublisherPriceBook, PublisherState, SeatDefaultsWire } from "@/lib/api/controlPlane";
import { backchannelUriProblem, looksLikeHttps, looksLikeVideo, slugFrom, SLUG_PATTERN } from "../model";

/** The billing periods a plan can be priced for (the server's `INTERVALS`). */
export const PERIODS = ["monthly", "quarterly", "semi_annual", "annual", "biennial", "triennial"] as const;
export type Period = (typeof PERIODS)[number];
export const PERIOD_NAME: Record<Period, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  semi_annual: "Every 6 months",
  annual: "Yearly",
  biennial: "Every 2 years",
  triennial: "Every 3 years",
};

/** ADR-080: the product page's "What you get" cards and FAQs. */
export interface FeatureCardDraft {
  key: string;
  title: string;
  description: string;
  icon: string;
}

export interface FaqDraft {
  key: string;
  question: string;
  answer: string;
}

/** The catalog's icon keys a feature card may use ("" = a tick). */
export const FEATURE_ICONS = ["", "customers", "users", "chart", "board", "book", "headset", "box", "megaphone", "wallet", "cart", "cog", "calendar", "shield"] as const;

export const LIMITS = {
  name: 128,
  tagline: 160,
  description: 4000,
  feature: 200,
  features: 12,
  planName: 128,
  planCaption: 160,
  planHighlights: 5000,
  videoTitle: 120,
  videoDescription: 500,
  storeTitle: 128,
  storeSummary: 200,
  featureCards: 24,
  featureTitle: 80,
  featureText: 240,
  faqs: 30,
  faqQuestion: 200,
  faqAnswer: 1500,
  altText: 200,
} as const;

export type PriceBook = PublisherPriceBook;

/** ADR-084: how a member comes to hold a seat. */
export type SeatAssignment = "optional" | "required";
export const SEAT_ASSIGNMENT_NAME: Record<SeatAssignment, string> = { optional: "Optional", required: "Required" };
/** A sanity bound on input (the server's `MAX_SEATS`), never a commercial limit. */
export const MAX_SEATS = 100_000;
/** The universal default when the server sends none (an older server). */
export const UNIVERSAL_SEATS = 50;

/** A product's seat defaults as the page edits them (text as typed). */
export interface SeatDefaults {
  included: string;
  trial: string;
  freePlan: string;
  assignment: SeatAssignment;
}

export function seatDefaultsFrom(raw: Partial<SeatDefaultsWire> | null | undefined): SeatDefaults {
  const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? String(v) : String(UNIVERSAL_SEATS));
  return {
    included: n(raw?.default_included_seats),
    trial: n(raw?.default_trial_seats),
    freePlan: n(raw?.default_free_plan_seats),
    assignment: raw?.seat_assignment === "required" ? "required" : "optional",
  };
}

/** A whole number from 1 to MAX_SEATS, or null. */
export function seatCount(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= MAX_SEATS ? n : null;
}

/** What a plan card's seats resolve to, and where the number comes from - the
 * server's `seat_policy.plan_seats`, for display only. */
export function planSeatsShown(plan: PlanDraft, defaults: SeatDefaults): { seats: number | null; inherited: boolean; perUser: boolean } {
  const perUser = plan.perUser && !plan.free;
  if (plan.seatsCustom) return { seats: seatCount(plan.seats), inherited: false, perUser };
  if (perUser) return { seats: 1, inherited: false, perUser };
  const base = seatCount(plan.free ? defaults.freePlan : defaults.included);
  const max = plan.maxSeats.trim() ? seatCount(plan.maxSeats) : null;
  return { seats: base !== null && max !== null ? Math.min(base, max) : base, inherited: true, perUser };
}
export type { PublisherBootstrap, PublisherPlanRow, PublisherState };

/** One plan card. Amounts are the text typed; `id` is null until saved. */
export interface PlanDraft {
  key: string;
  id: string | null;
  code: string;
  status: string;
  name: string;
  caption: string;
  /** One highlight per line - stored as the plan's description (a bullet list). */
  highlights: string;
  free: boolean;
  bookId: string;
  prices: Record<Period, string>;
  /** Which periods are offered. */
  offered: Record<Period, boolean>;
  perUser: boolean;
  setupFee: string;
  discount: string;
  /** ADR-084: false = the plan follows the product's default seats (shown, not typed). */
  seatsCustom: boolean;
  /** The plan's own included seats, when `seatsCustom`. */
  seats: string;
  maxSeats: string;
  /** "" = the product's seat assignment policy. */
  assignment: "" | SeatAssignment;
  /** A free trial may start on this plan. */
  trialEnabled: boolean;
  /** Trial length; empty or 0 = the product's default trial length. */
  trialDays: string;
  /** Trial seats; empty = the product's default trial seats. */
  trialSeats: string;
  visible: boolean;
  recommended: boolean;
  /** Has a published version (it is, or was, sold). */
  published: boolean;
  advancedOpen: boolean;
  /** ADR-080: why a saved plan is or is not in the Store (the server's word). */
  storeState?: PublisherPlanRow["store_state"];
}

let planSeq = 0;
export function newPlanKey(): string {
  planSeq += 1;
  return `new-${Date.now().toString(36)}-${planSeq}`;
}

const emptyPrices = (): Record<Period, string> => ({ monthly: "", quarterly: "", semi_annual: "", annual: "", biennial: "", triennial: "" });
const noneOffered = (): Record<Period, boolean> => ({ monthly: false, quarterly: false, semi_annual: false, annual: false, biennial: false, triennial: false });
export { noneOffered };

let contentSeq = 0;
export function contentKey(): string {
  contentSeq += 1;
  return `c-${Date.now().toString(36)}-${contentSeq}`;
}

export function blankPlan(bookId: string, name = ""): PlanDraft {
  return {
    key: newPlanKey(),
    id: null,
    code: "",
    status: "draft",
    name,
    caption: "",
    highlights: "",
    free: false,
    bookId,
    prices: emptyPrices(),
    offered: { ...noneOffered(), monthly: true },
    perUser: false,
    setupFee: "",
    discount: "",
    seatsCustom: false,
    seats: "",
    maxSeats: "",
    assignment: "",
    trialEnabled: false,
    trialDays: "",
    trialSeats: "",
    visible: true,
    recommended: false,
    published: false,
    advancedOpen: false,
  };
}

/** `- 5 users\n- Automation` -> `5 users\nAutomation` (one per line, as typed). */
export function highlightsFromDescription(description: string): string {
  return description
    .split("\n")
    .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
    .filter(Boolean)
    .join("\n");
}

/** One highlight per line -> the bullet list the Store renders. */
export function descriptionFromHighlights(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `- ${line}`)
    .join("\n");
}

export function planFromRow(row: PublisherPlanRow, books: PriceBook[]): PlanDraft {
  const book = books.find((b) => b.id === row.price_book_id) ?? books[0];
  const currency = row.currency ?? book?.currency ?? "INR";
  const prices = emptyPrices();
  const offered = noneOffered();
  for (const period of PERIODS) {
    const amount = row.prices[period];
    if (amount !== undefined && amount !== null) {
      offered[period] = true;
      prices[period] = amount === 0 ? "" : toMajor(amount, currency);
    }
  }
  if (!PERIODS.some((p) => offered[p])) offered.monthly = true;
  return {
    key: `plan-${row.id}`,
    id: row.id,
    code: row.code,
    status: row.status,
    name: row.name,
    caption: row.caption,
    highlights: highlightsFromDescription(row.description),
    free: row.free,
    bookId: book?.id ?? "",
    prices,
    offered,
    perUser: row.per_user,
    setupFee: row.setup_fee_minor ? toMajor(row.setup_fee_minor, currency) : "",
    discount: row.discount_bp ? formatBasisPoints(row.discount_bp).replace(/%$/, "") : "",
    // ADR-084: an older server sends no seats_source - its number is the plan's own.
    seatsCustom: (row.seats_source ?? "plan") === "plan",
    seats: (row.seats_source ?? "plan") === "plan" && row.included_seats !== null ? String(row.included_seats) : "",
    maxSeats: row.max_seats === null ? "" : String(row.max_seats),
    assignment: row.seat_assignment === "optional" || row.seat_assignment === "required" ? row.seat_assignment : "",
    trialEnabled: Boolean(row.trial_enabled),
    trialDays: row.trial_days ? String(row.trial_days) : "",
    trialSeats: row.trial_seats ? String(row.trial_seats) : "",
    visible: row.visible,
    recommended: row.recommended,
    published: row.published,
    advancedOpen: false,
    storeState: row.store_state,
  };
}

/** A screenshot on the page: stored (`mediaId`) or chosen and not yet uploaded (`file`). */
export interface ShotDraft {
  key: string;
  mediaId: string | null;
  file: File | null;
  /** A `data:` preview of a chosen file, or the stored image's address. */
  src: string | null;
  caption: string;
  /** The caption as stored, to send only a change. */
  savedCaption: string;
  /** ADR-080: what a screen reader says ("" = the caption), and as stored. */
  alt?: string;
  savedAlt?: string;
  progress: number | null;
}

/** An image the page holds in one slot (logo, cover, video thumbnail). */
export interface ImageSlot {
  mediaId: string | null;
  file: File | null;
  /** The stored one is to be removed on save. */
  removed: boolean;
  progress: number | null;
}

export const emptySlot = (): ImageSlot => ({ mediaId: null, file: null, removed: false, progress: null });

export interface PublisherDraft {
  productId: string | null;
  name: string;
  slug: string;
  slugTouched: boolean;
  /** Fixed once the product has been on sale (the server refuses a change). */
  slugLocked: boolean;
  category: string;
  tagline: string;
  applicationUrl: string;
  description: string;
  features: string[];
  videoMode: "none" | "link" | "upload";
  videoUrl: string;
  videoFile: File | null;
  videoStored: { id: string; content_type: string; size_bytes: number } | null;
  videoRemoved: boolean;
  videoProgress: number | null;
  videoTitle: string;
  videoDescription: string;
  logo: ImageSlot;
  banner: ImageSlot;
  poster: ImageSlot;
  shots: ShotDraft[];
  removedShots: string[];
  marketingUrl: string;
  documentationUrl: string;
  supportUrl: string;
  storeTitle: string;
  storeSummary: string;
  // Advanced settings (collapsed).
  launchUrl: string;
  ssoEnabled: boolean;
  redirectUri: string;
  /** ADR-069: optional, with single sign-on only; same origin as the callback URL. */
  backchannelUri: string;
  healthUrl: string;
  /** The product already has an integration: launch and sign-in are edited on its Integration tab. */
  hasIntegration: boolean;
  channels: { customer_store_enabled: boolean; reseller_enabled: boolean; affiliate_enabled: boolean; white_label_enabled: boolean };
  /** Whether any plan offers a free trial (derived from the plan cards when saved). */
  trialEnabled: boolean;
  /** The product's default trial length (days), used by a plan with none of its own. */
  trialDays: string;
  /** ADR-084: the product's seat defaults and assignment policy. */
  seats: SeatDefaults;
  plans: PlanDraft[];
  /** ADR-080. */
  featureCards: FeatureCardDraft[];
  faqs: FaqDraft[];
}

export function blankDraft(bookId: string, seatDefaults?: Partial<SeatDefaultsWire> | null): PublisherDraft {
  return {
    productId: null,
    name: "",
    slug: "",
    slugTouched: false,
    slugLocked: false,
    category: "",
    tagline: "",
    applicationUrl: "",
    description: "",
    features: [""],
    videoMode: "none",
    videoUrl: "",
    videoFile: null,
    videoStored: null,
    videoRemoved: false,
    videoProgress: null,
    videoTitle: "",
    videoDescription: "",
    logo: emptySlot(),
    banner: emptySlot(),
    poster: emptySlot(),
    shots: [],
    removedShots: [],
    marketingUrl: "",
    documentationUrl: "",
    supportUrl: "",
    storeTitle: "",
    storeSummary: "",
    launchUrl: "",
    ssoEnabled: false,
    redirectUri: "",
    backchannelUri: "",
    healthUrl: "",
    hasIntegration: false,
    // New products start safe: on the customer Store only once published;
    // partners sell or promote it only when staff switch that on.
    channels: { customer_store_enabled: true, reseller_enabled: false, affiliate_enabled: false, white_label_enabled: false },
    trialEnabled: false,
    trialDays: "14",
    seats: seatDefaultsFrom(seatDefaults),
    plans: [blankPlan(bookId, "Starter")],
    featureCards: [],
    faqs: [],
  };
}

/** The slug the page uses: typed in Advanced Settings, or the name's. */
export function effectiveSlug(draft: PublisherDraft): string {
  return draft.slugTouched || draft.slugLocked ? draft.slug : slugFrom(draft.name);
}

export type Problems = Record<string, string>;

function bookOf(books: PriceBook[], id: string): PriceBook | undefined {
  return books.find((b) => b.id === id);
}

/** What the page refuses before asking the server. `publish` adds what
 * publishing needs (the server checks again, with its own checklist). */
export function check(draft: PublisherDraft, books: PriceBook[], { publish, takenSlugs }: { publish: boolean; takenSlugs: Set<string> }): Problems {
  const out: Problems = {};
  const name = draft.name.trim();
  if (!name) out.name = "Enter the product name.";
  else if (name.length > LIMITS.name) out.name = `The name is at most ${LIMITS.name} characters.`;
  const slug = effectiveSlug(draft);
  // An empty name already says what is missing; the address it makes is not a second problem.
  if (!slug) {
    if (draft.slugTouched || draft.slugLocked) out.slug = "Enter the store address.";
  } else if (!SLUG_PATTERN.test(slug)) out.slug = "Use lowercase letters, numbers and single hyphens, starting with a letter.";
  else if (!draft.productId && takenSlugs.has(slug)) out.slug = "Another product already uses this address. Change it in Advanced Settings.";
  if (!draft.tagline.trim()) {
    if (publish) out.tagline = "Enter a short description.";
  } else if (draft.tagline.length > LIMITS.tagline) out.tagline = `At most ${LIMITS.tagline} characters.`;
  if (publish && !draft.category) out.category = "Choose a category.";
  const url = draft.applicationUrl.trim();
  if (url && !looksLikeHttps(url)) out.applicationUrl = "Enter an https:// address.";
  if (publish && !url && !draft.launchUrl.trim() && !draft.hasIntegration) out.applicationUrl = "Enter the application URL customers open.";
  if (publish && !draft.logo.mediaId && !draft.logo.file) out.logo = "Add the product logo.";
  if (draft.logo.removed && !draft.logo.file && publish) out.logo = "Add the product logo.";
  if (draft.description.length > LIMITS.description) out.description = `At most ${LIMITS.description.toLocaleString()} characters.`;
  const features = draft.features.map((f) => f.trim()).filter(Boolean);
  if (features.length > LIMITS.features) out.features = `At most ${LIMITS.features} key features.`;
  draft.features.forEach((f, i) => {
    if (f.length > LIMITS.feature) out[`features.${i}`] = `At most ${LIMITS.feature} characters.`;
  });
  if (draft.videoMode === "link" && draft.videoUrl.trim() && !looksLikeVideo(draft.videoUrl.trim())) out.videoUrl = "Paste a YouTube or Vimeo link.";
  if (draft.videoTitle.length > LIMITS.videoTitle) out.videoTitle = `At most ${LIMITS.videoTitle} characters.`;
  if (draft.videoDescription.length > LIMITS.videoDescription) out.videoDescription = `At most ${LIMITS.videoDescription} characters.`;
  for (const [key, value] of [
    ["marketingUrl", draft.marketingUrl],
    ["documentationUrl", draft.documentationUrl],
    ["supportUrl", draft.supportUrl],
    ["launchUrl", draft.launchUrl],
    ["healthUrl", draft.healthUrl],
    ["redirectUri", draft.redirectUri],
  ] as const) {
    if (value.trim() && !looksLikeHttps(value.trim())) out[key] = "Enter an https:// address.";
  }
  if (draft.ssoEnabled && draft.launchUrl.trim() && !draft.redirectUri.trim() && !draft.hasIntegration) out.redirectUri = "With sign-in through WorkEasy360 on, enter the product's sign-in callback URL.";
  if (draft.ssoEnabled && draft.launchUrl.trim() && draft.backchannelUri.trim() && !draft.hasIntegration) {
    // The registry's own rule (manifest backchannel_logout_uri): https, no
    // query or fragment, and the origin of a registered callback URL.
    const problem = backchannelUriProblem(draft.backchannelUri, draft.redirectUri.trim() ? [draft.redirectUri] : []);
    if (problem) out.backchannelUri = problem;
  }
  if (draft.trialEnabled || draft.plans.some((p) => p.trialEnabled)) {
    const days = Number(draft.trialDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) out.trialDays = "A trial lasts 1 to 365 days.";
  }
  const seatRange = `A whole number from 1 to ${MAX_SEATS.toLocaleString("en-IN")}.`;
  if (seatCount(draft.seats.included) === null) out.seatsIncluded = seatRange;
  if (seatCount(draft.seats.trial) === null) out.seatsTrial = seatRange;
  if (seatCount(draft.seats.freePlan) === null) out.seatsFreePlan = seatRange;
  if (draft.featureCards.length > LIMITS.featureCards) out.featureCards = `At most ${LIMITS.featureCards} feature cards.`;
  draft.featureCards.forEach((c, i) => {
    if (!c.title.trim() && c.description.trim()) out[`featureCards.${i}`] = "Give the card a title.";
    else if (c.title.length > LIMITS.featureTitle) out[`featureCards.${i}`] = `A title is at most ${LIMITS.featureTitle} characters.`;
    else if (c.description.length > LIMITS.featureText) out[`featureCards.${i}`] = `A description is at most ${LIMITS.featureText} characters.`;
  });
  if (draft.faqs.length > LIMITS.faqs) out.faqs = `At most ${LIMITS.faqs} questions.`;
  draft.faqs.forEach((q, i) => {
    const hasQ = Boolean(q.question.trim());
    const hasA = Boolean(q.answer.trim());
    if (hasQ !== hasA) out[`faqs.${i}`] = hasQ ? "Write the answer." : "Write the question.";
    else if (q.question.length > LIMITS.faqQuestion) out[`faqs.${i}`] = `A question is at most ${LIMITS.faqQuestion} characters.`;
    else if (q.answer.length > LIMITS.faqAnswer) out[`faqs.${i}`] = `An answer is at most ${LIMITS.faqAnswer.toLocaleString()} characters.`;
  });
  if (draft.storeTitle.length > LIMITS.storeTitle) out.storeTitle = `At most ${LIMITS.storeTitle} characters.`;
  if (draft.storeSummary.length > LIMITS.storeSummary) out.storeSummary = `At most ${LIMITS.storeSummary} characters.`;

  let sellable = 0;
  draft.plans.forEach((plan, i) => {
    const at = (field: string) => `plans.${i}.${field}`;
    if (!plan.name.trim()) out[at("name")] = "Give the plan a name.";
    else if (plan.name.length > LIMITS.planName) out[at("name")] = `At most ${LIMITS.planName} characters.`;
    if (plan.caption.length > LIMITS.planCaption) out[at("caption")] = `At most ${LIMITS.planCaption} characters.`;
    if (plan.highlights.length > LIMITS.planHighlights) out[at("highlights")] = "Too long.";
    const book = bookOf(books, plan.bookId);
    const periods = PERIODS.filter((p) => plan.offered[p]);
    if (periods.length === 0 && !plan.free) out[at("prices")] = "Choose at least one billing period.";
    let priced = plan.free;
    if (!plan.free) {
      if (!book) out[at("bookId")] = "Choose the currency.";
      for (const period of periods) {
        const text = plan.prices[period].trim();
        if (!text) {
          if (publish) out[at(`prices.${period}`)] = "Enter the price.";
          continue;
        }
        const minor = book ? toMinor(text, book.currency) : null;
        if (minor === null) out[at(`prices.${period}`)] = `Enter an amount like 499${book && book.currency !== "JPY" ? " or 499.00" : ""}.`;
        else if (minor === 0) out[at(`prices.${period}`)] = "A paid plan costs more than zero - mark it Free instead.";
        else priced = true;
      }
      if (plan.setupFee.trim() && (!book || toMinor(plan.setupFee, book.currency) === null)) out[at("setupFee")] = "Enter an amount.";
      if (plan.discount.trim()) {
        const bp = toBasisPoints(plan.discount);
        if (bp === null || bp >= 10000) out[at("discount")] = "Enter a percentage below 100.";
      }
    } else if (!book) out[at("bookId")] = "Choose the currency.";
    const seats = plan.seatsCustom ? seatCount(plan.seats) : null;
    if (plan.seatsCustom && seats === null) out[at("seats")] = seatRange;
    if (plan.maxSeats.trim()) {
      const max = seatCount(plan.maxSeats);
      if (max === null || (seats !== null && max < seats)) out[at("maxSeats")] = "At least the seats included.";
    }
    const trial = Number(plan.trialDays.trim() || "0");
    if (!Number.isInteger(trial) || trial < 0 || trial > 365) out[at("trialDays")] = "0 to 365 days (empty for the product's default).";
    if (plan.trialSeats.trim() && seatCount(plan.trialSeats) === null) out[at("trialSeats")] = seatRange;
    if (priced && plan.visible) sellable += 1;
  });
  if (draft.plans.filter((p) => p.recommended).length > 1) out.plans = "Only one plan can be Recommended.";
  if (publish && sellable === 0) out.plans = "Add at least one visible plan with a price (or a Free plan) to publish.";
  return out;
}

/** The request the page saves (POST/PUT `admin/products[/<id>]/publisher`). */
export function toRequest(draft: PublisherDraft, books: PriceBook[]): Record<string, unknown> {
  const features = draft.features.map((f) => f.trim()).filter(Boolean);
  const product: Record<string, unknown> = {
    name: draft.name.trim(),
    category: draft.category,
    tagline: draft.tagline.trim(),
    description: draft.description.trim(),
    application_url: draft.applicationUrl.trim(),
    marketing_url: draft.marketingUrl.trim(),
    documentation_url: draft.documentationUrl.trim(),
    support_url: draft.supportUrl.trim(),
    store_title: draft.storeTitle.trim(),
    store_summary: draft.storeSummary.trim(),
    video_url: draft.videoMode === "link" ? draft.videoUrl.trim() : "",
    video_title: draft.videoMode === "none" ? "" : draft.videoTitle.trim(),
    video_description: draft.videoMode === "none" ? "" : draft.videoDescription.trim(),
    highlights: features,
    feature_cards: draft.featureCards
      .filter((c) => c.title.trim() || c.description.trim())
      .map((c) => ({ title: c.title.trim(), description: c.description.trim(), icon: c.icon })),
    faqs: draft.faqs.filter((q) => q.question.trim() || q.answer.trim()).map((q) => ({ question: q.question.trim(), answer: q.answer.trim() })),
    ...draft.channels,
    // ADR-084: the product's seat defaults (the server validates them again).
    default_included_seats: seatCount(draft.seats.included) ?? UNIVERSAL_SEATS,
    default_trial_seats: seatCount(draft.seats.trial) ?? UNIVERSAL_SEATS,
    default_free_plan_seats: seatCount(draft.seats.freePlan) ?? UNIVERSAL_SEATS,
    seat_assignment: draft.seats.assignment,
  };
  if (!draft.slugLocked) product.slug = effectiveSlug(draft);
  const body: Record<string, unknown> = { product, plans: draft.plans.map((plan) => planRequest(plan, books)) };
  const launch = draft.launchUrl.trim() || draft.applicationUrl.trim();
  if (!draft.productId && draft.launchUrl.trim()) {
    body.integration = {
      launch_url: launch,
      sso_enabled: draft.ssoEnabled,
      redirect_uri: draft.redirectUri.trim(),
      health_url: draft.healthUrl.trim(),
      ...(draft.ssoEnabled && draft.backchannelUri.trim() ? { backchannel_logout_uri: draft.backchannelUri.trim() } : {}),
    };
  }
  // ADR-084: the trial is on while any plan card offers one; its length here is
  // the product's default (a plan's own length overrides it).
  const trialOn = draft.plans.some((p) => p.trialEnabled);
  const days = Number(draft.trialDays);
  body.trial = { enabled: trialOn, duration_days: Number.isInteger(days) && days >= 1 && days <= 365 ? days : 14 };
  return body;
}

function planRequest(plan: PlanDraft, books: PriceBook[]): Record<string, unknown> {
  const book = books.find((b) => b.id === plan.bookId);
  const currency = book?.currency ?? "INR";
  const prices: Record<string, number> = {};
  if (plan.free) {
    const first = PERIODS.find((p) => plan.offered[p]) ?? "monthly";
    prices[first] = 0;
  } else {
    for (const period of PERIODS) {
      if (!plan.offered[period]) continue;
      const minor = toMinor(plan.prices[period], currency);
      if (minor !== null && minor > 0) prices[period] = minor;
    }
  }
  const discount = plan.discount.trim() ? toBasisPoints(plan.discount) : null;
  return {
    id: plan.id,
    name: plan.name.trim(),
    caption: plan.caption.trim(),
    description: descriptionFromHighlights(plan.highlights),
    free: plan.free,
    price_book_id: book?.id ?? null,
    prices,
    per_user: plan.perUser,
    setup_fee_minor: plan.setupFee.trim() ? (toMinor(plan.setupFee, currency) ?? 0) : 0,
    discount_bp: discount ?? 0,
    // ADR-084: null = follow the product's default seats.
    included_seats: plan.seatsCustom ? seatCount(plan.seats) : null,
    max_seats: plan.maxSeats.trim() ? Number(plan.maxSeats) : null,
    seat_assignment: plan.assignment,
    trial_enabled: plan.trialEnabled,
    trial_days: Number(plan.trialDays.trim() || "0") || 0,
    trial_seats: plan.trialSeats.trim() ? seatCount(plan.trialSeats) : null,
    visible: plan.visible,
    recommended: plan.recommended,
  };
}

/** A server field (`plans.0.prices.monthly`, `video_url`) -> the page's key. */
export function fieldKey(field: string | undefined | null): string | null {
  if (!field) return null;
  const map: Record<string, string> = {
    application_url: "applicationUrl",
    video_url: "videoUrl",
    video_title: "videoTitle",
    video_description: "videoDescription",
    marketing_url: "marketingUrl",
    documentation_url: "documentationUrl",
    support_url: "supportUrl",
    store_title: "storeTitle",
    store_summary: "storeSummary",
    redirect_uri: "redirectUri",
    backchannel_logout_uri: "backchannelUri",
    launch_url: "launchUrl",
    health_url: "healthUrl",
    highlights: "features",
    duration_days: "trialDays",
    default_included_seats: "seatsIncluded",
    default_trial_seats: "seatsTrial",
    default_free_plan_seats: "seatsFreePlan",
    seat_assignment: "seatAssignment",
    feature_cards: "featureCards",
    faqs: "faqs",
  };
  const plan = /^plans\.(\d+)\.?(.*)$/.exec(field);
  if (plan) {
    const rest = plan[2]
      .replace(/^price_book_id$/, "bookId")
      .replace(/^included_seats$/, "seats")
      .replace(/^max_seats$/, "maxSeats")
      .replace(/^trial_days$/, "trialDays")
      .replace(/^trial_seats$/, "trialSeats")
      .replace(/^trial_enabled$/, "trialEnabled")
      .replace(/^seat_assignment$/, "assignment")
      .replace(/^setup_fee_minor$/, "setupFee")
      .replace(/^discount_bp$/, "discount")
      .replace(/^description$/, "highlights");
    return rest ? `plans.${plan[1]}.${rest}` : "plans";
  }
  return map[field] ?? field;
}

/** A saved product as the page edits it (`GET admin/products/<id>/publisher`).
 * `mediaUrl` turns a stored image id into its staff address. */
export function fromState(state: PublisherState, mediaUrl: (mediaId: string) => string): PublisherDraft {
  const p = state.product;
  const books = state.books;
  const media = p.media ?? [];
  const one = (kind: string) => media.find((m) => m.kind === kind);
  const slot = (kind: string): ImageSlot => ({ ...emptySlot(), mediaId: one(kind)?.id ?? null });
  const listing = state.listing;
  const video = state.video;
  const plans = state.plans.map((row) => planFromRow(row, books));
  return {
    productId: p.id,
    name: p.name,
    slug: p.slug,
    slugTouched: true,
    slugLocked: Boolean(p.activated_at),
    category: p.category ?? "",
    tagline: p.tagline ?? "",
    applicationUrl: listing.application_url || p.application_url || "",
    description: listing.description ?? p.description ?? "",
    features: listing.highlights.length ? [...listing.highlights] : [""],
    videoMode: video ? "upload" : listing.video_url ? "link" : "none",
    videoUrl: listing.video_url ?? "",
    videoFile: null,
    videoStored: video,
    videoRemoved: false,
    videoProgress: null,
    videoTitle: listing.video_title ?? "",
    videoDescription: listing.video_description ?? "",
    logo: slot("logo"),
    banner: slot("banner"),
    poster: slot("video_poster"),
    shots: media
      .filter((m) => m.kind === "screenshot")
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((m) => ({
        key: `shot-${m.id}`,
        mediaId: m.id,
        file: null,
        src: mediaUrl(m.id),
        caption: m.caption,
        savedCaption: m.caption,
        alt: m.alt_text ?? "",
        savedAlt: m.alt_text ?? "",
        progress: null,
      })),
    removedShots: [],
    marketingUrl: listing.marketing_url ?? "",
    documentationUrl: listing.documentation_url ?? "",
    supportUrl: listing.support_url ?? "",
    storeTitle: listing.store_title ?? "",
    storeSummary: listing.store_summary ?? "",
    launchUrl: p.launch_url ?? "",
    ssoEnabled: p.integration?.sign_in_mode === "sso_only",
    redirectUri: "",
    backchannelUri: "",
    healthUrl: "",
    hasIntegration: Boolean(p.integration),
    channels: {
      customer_store_enabled: p.customer_store_enabled,
      reseller_enabled: p.reseller_enabled,
      affiliate_enabled: p.affiliate_enabled,
      white_label_enabled: p.white_label_enabled,
    },
    trialEnabled: Boolean(p.channels?.trial?.enabled),
    trialDays: String(p.channels?.trial?.duration_days ?? 14),
    seats: seatDefaultsFrom(p),
    plans: plans.length ? plans : [blankPlan(books[0]?.id ?? "", "Starter")],
    featureCards: (listing.feature_cards ?? []).map((c) => ({ key: contentKey(), title: c.title, description: c.description, icon: c.icon })),
    faqs: (listing.faqs ?? []).map((q) => ({ key: contentKey(), question: q.question, answer: q.answer })),
  };
}

/** The page's name for each field, for the message that says what to fix. */
const FIELD_LABEL: Record<string, string> = {
  name: "Product name",
  slug: "Store address",
  category: "Product category",
  tagline: "Short description",
  applicationUrl: "Application URL",
  logo: "Product logo",
  description: "Full description",
  features: "Key features",
  featureCards: "What you get cards",
  faqs: "Questions before you buy",
  videoUrl: "Video link",
  videoTitle: "Video title",
  videoDescription: "Video description",
  marketingUrl: "Learn more URL",
  documentationUrl: "Documentation URL",
  supportUrl: "Support URL",
  storeTitle: "Store title",
  storeSummary: "Store summary",
  launchUrl: "Launch URL",
  redirectUri: "Sign-in callback URL",
  backchannelUri: "Back-channel logout URL",
  healthUrl: "Health check URL",
  trialDays: "Default trial length",
  seatsIncluded: "Default included seats",
  seatsTrial: "Default free trial seats",
  seatsFreePlan: "Default free plan seats",
  seatAssignment: "Manual seat assignment",
  plans: "Plans",
  // The server names its publish checklist "listing" (e.g. "Missing: WorkEasy360 sign-in verified").
  listing: "Publishing",
};
const PLAN_FIELD_LABEL: Record<string, string> = {
  name: "name",
  caption: "short description",
  highlights: "highlights",
  bookId: "currency",
  prices: "billing periods",
  seats: "included seats",
  maxSeats: "seat limit",
  assignment: "seat assignment",
  trialDays: "trial length",
  trialSeats: "trial seats",
  setupFee: "set-up fee",
  discount: "discount",
};

/** "Product name, Plan 2 price" - what the problems are, in page order. */
export function problemLabels(problems: Problems, plans: PlanDraft[]): string[] {
  const out: string[] = [];
  for (const key of Object.keys(problems)) {
    const plan = /^plans\.(\d+)\.([a-zA-Z]+)/.exec(key);
    let label: string;
    if (plan) {
      const n = Number(plan[1]);
      const what = plan[2] === "prices" && key.split(".").length > 3 ? "price" : (PLAN_FIELD_LABEL[plan[2]] ?? plan[2]);
      label = `${plans[n]?.name.trim() || `Plan ${n + 1}`} ${what}`;
    } else {
      label = FIELD_LABEL[key.split(".")[0]] ?? key;
    }
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

/** The fields kept under Advanced settings and Advanced details (closed until
 * opened), and each plan's Advanced plan settings: a problem there opens them. */
const ADVANCED_KEYS = new Set(["slug", "launchUrl", "redirectUri", "backchannelUri", "healthUrl"]);
const DETAIL_KEYS = new Set(["marketingUrl", "documentationUrl", "supportUrl", "storeTitle", "storeSummary"]);
// ADR-084: seats, seat assignment and the free trial are on the card itself, never hidden.
const PLAN_ADVANCED_FIELDS = new Set(["maxSeats", "setupFee", "discount"]);

export function hiddenParts(problems: Problems): { advanced: boolean; details: boolean; planIndexes: number[] } {
  const keys = Object.keys(problems);
  const planIndexes = [
    ...new Set(
      keys.flatMap((key) => {
        const plan = /^plans\.(\d+)\.([a-zA-Z]+)/.exec(key);
        return plan && PLAN_ADVANCED_FIELDS.has(plan[2]) ? [Number(plan[1])] : [];
      }),
    ),
  ];
  return { advanced: keys.some((k) => ADVANCED_KEYS.has(k)), details: keys.some((k) => DETAIL_KEYS.has(k)), planIndexes };
}

/** "₹999/month · 50 included seats (product default) · Free trial 14 days, 50 seats ·
 * Manual seat assignment optional" - the plan card's one-line summary (ADR-084). */
export function planSummary(plan: PlanDraft, defaults: SeatDefaults, book: PriceBook | undefined, productTrialDays: string): string[] {
  const parts: string[] = [];
  const period = PERIODS.find((p) => plan.offered[p]) ?? "monthly";
  const per = PERIOD_UNIT[period];
  if (plan.free) parts.push("Free");
  else {
    const minor = book ? toMinor(plan.prices[period], book.currency) : null;
    parts.push(minor && book ? `${moneyText(minor, book.currency)}/${per}${plan.perUser ? " per user" : ""}` : `Price not set (${PERIOD_NAME[period].toLowerCase()})`);
  }
  const shown = planSeatsShown(plan, defaults);
  if (shown.perUser && !plan.seatsCustom) parts.push("1 seat per user bought");
  else if (shown.seats === null) parts.push("Included seats not set");
  else parts.push(`${shown.seats.toLocaleString("en-IN")} included seat${shown.seats === 1 ? "" : "s"}${shown.inherited ? " (product default)" : ""}${shown.perUser ? " per user bought" : ""}`);
  if (plan.trialEnabled) {
    const days = Number(plan.trialDays.trim() || "0") || Number(productTrialDays) || 14;
    const seats = seatCount(plan.trialSeats) ?? seatCount(defaults.trial) ?? UNIVERSAL_SEATS;
    parts.push(`Free trial ${days} day${days === 1 ? "" : "s"}, ${seats.toLocaleString("en-IN")} trial seat${seats === 1 ? "" : "s"}`);
  } else parts.push("No free trial");
  const assignment = plan.assignment || defaults.assignment;
  parts.push(`Manual seat assignment ${SEAT_ASSIGNMENT_NAME[assignment].toLowerCase()}`);
  return parts;
}

const PERIOD_UNIT: Record<Period, string> = {
  monthly: "month",
  quarterly: "quarter",
  semi_annual: "6 months",
  annual: "year",
  biennial: "2 years",
  triennial: "3 years",
};

function moneyText(minor: number, currency: string): string {
  const exponent = currency === "JPY" ? 0 : 2;
  const value = minor / 10 ** exponent;
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: Number.isInteger(value) ? 0 : exponent }).format(value);
  } catch {
    return `${value} ${currency}`;
  }
}
