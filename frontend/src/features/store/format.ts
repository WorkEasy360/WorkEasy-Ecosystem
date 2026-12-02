/**
 * How the Store words a billing period and a date (ADR-080) - one place, used by
 * the cards, the product page, the checkout and the confirmation in both Stores,
 * so a plan is never "per month" on one screen and "per year" on another. The
 * period always comes from the price row the server sent; nothing here guesses one.
 */

/** The period's own name ("Yearly"). */
export const PERIOD_LABEL: Record<string, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  semi_annual: "Half-yearly",
  annual: "Yearly",
  biennial: "2 years",
  triennial: "3 years",
};

/** After a price: "₹9,999/year". */
export const PER: Record<string, string> = {
  monthly: "month",
  quarterly: "quarter",
  semi_annual: "6 months",
  annual: "year",
  biennial: "2 years",
  triennial: "3 years",
};

/** How long one period lasts ("12 months"). */
export const PERIOD_TERM: Record<string, string> = {
  monthly: "1 month",
  quarterly: "3 months",
  semi_annual: "6 months",
  annual: "12 months",
  biennial: "24 months",
  triennial: "36 months",
};

export const PERIOD_MONTHS: Record<string, number> = {
  monthly: 1,
  quarterly: 3,
  semi_annual: 6,
  annual: 12,
  biennial: 24,
  triennial: 36,
};

export function perLabel(interval: string): string {
  return PER[interval] ?? interval.replace(/_/g, " ");
}

export function termLabel(interval: string): string {
  return PERIOD_TERM[interval] ?? interval.replace(/_/g, " ");
}

export function periodLabel(interval: string): string {
  return PERIOD_LABEL[interval] ?? interval.replace(/_/g, " ");
}

/** "2 Jan 2027" - the customer's locale, never a raw timestamp. `null` for a missing or bad date. */
export function dayLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/** A trial's length in words: "1 month" for 30/31 days, else "14 days". */
export function trialLength(days: number | null | undefined): string | null {
  if (!days || days <= 0) return null;
  if (days === 30 || days === 31) return "1 month";
  if (days % 30 === 0 && days <= 360) return `${days / 30} months`;
  return `${days} days`;
}

/** A trial's length before "trial", with its trailing space: "1-month ", "14-day ", or "" when unknown. */
export function trialAdjective(days: number | null | undefined): string {
  if (!days || days <= 0) return "";
  if (days === 30 || days === 31) return "1-month ";
  if (days % 30 === 0 && days <= 360) return `${days / 30}-month `;
  return `${days}-day `;
}

/** The date `months` (calendar) after `from` - an estimate for display; the server dates every term. */
export function addMonths(from: Date, months: number): Date {
  const out = new Date(from.getTime());
  const day = out.getDate();
  out.setMonth(out.getMonth() + months);
  if (out.getDate() < day) out.setDate(0);
  return out;
}
