import type { OrgSubscription } from "@/lib/api/console";

/**
 * The dashboard's one rule for "what renews soon" (QA BUG-005, 2026-12-04). The
 * Renewals Due count, its "Next in N days" and the Upcoming Renewals list all come
 * from these functions, so they can never disagree.
 *
 * Days are calendar days in the time zone the dates are shown in (the browser's:
 * formatDate shows dates there, and organizations have no time zone of their own).
 * Before, the cut-off was "now + 30 x 24 hours", so two subscriptions both shown as
 * "3 Jan 2027" could fall on either side of it by a few hours.
 */

export const RENEWAL_WINDOW_DAYS = 30;
const DAY = 86_400_000;

/** When this subscription next renews or, for a trial, ends. A trial's end only while
 * it is a trial: an active subscription that once had a trial renews at its period end. */
export function renewalDate(sub: Pick<OrgSubscription, "status" | "trial_ends_at" | "current_period_end">): string | null {
  if (sub.status === "trialing" && sub.trial_ends_at) return sub.trial_ends_at;
  return sub.current_period_end ?? null;
}

/** Whole calendar days from `now`'s date to `iso`'s date, in the local time zone:
 * 0 for later today, 1 for tomorrow. Negative for a date already past. */
export function calendarDaysUntil(iso: string, now: number): number {
  const day = (t: number) => {
    const d = new Date(t);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  return Math.round((day(Date.parse(iso)) - day(now)) / DAY);
}

export interface RenewalLine {
  sub: OrgSubscription;
  item: OrgSubscription["items"][number];
  ends: string;
}

/** One line per product the organization holds through a subscription that is
 * neither ended nor set to cancel, with the date it renews (or its trial ends). */
export function subscriptionLines(subs: OrgSubscription[]): RenewalLine[] {
  return subs
    .filter((s) => s.status !== "expired" && s.status !== "cancelled")
    .flatMap((s) => {
      const ends = renewalDate(s);
      if (!ends) return [];
      return s.items.filter((i) => !i.removed_at && i.product_code).map((i) => ({ sub: s, item: i, ends }));
    });
}

/** The lines that renew within `days` calendar days from today (today included),
 * soonest first. A subscription set to cancel does not renew, so it is left out. */
export function renewalsDue(lines: RenewalLine[], now: number, days = RENEWAL_WINDOW_DAYS): RenewalLine[] {
  return lines
    .filter((l) => {
      if (l.sub.cancel_at) return false;
      const n = calendarDaysUntil(l.ends, now);
      return n >= 0 && n <= days && Date.parse(l.ends) >= now;
    })
    .sort((a, b) => Date.parse(a.ends) - Date.parse(b.ends));
}
