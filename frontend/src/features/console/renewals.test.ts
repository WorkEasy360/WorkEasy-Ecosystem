import { describe, expect, it } from "vitest";
import type { OrgSubscription } from "@/lib/api/console";
import { calendarDaysUntil, renewalDate, renewalsDue, subscriptionLines } from "./renewals";

/** QA BUG-005 (2026-12-04): four subscriptions renewing on 2 and 3 Jan 2027, seen on
 * 4 Dec 2026 around 13:15 IST. Two were counted; the two others, also shown as 3 Jan,
 * were left out because their UTC times fell a few hours past "now + 30 x 24 h". */

function sub(id: string, end: string, extra: Partial<OrgSubscription> = {}): OrgSubscription {
  return {
    id,
    status: "active",
    renewal_policy: "auto_renew",
    trial_ends_at: null,
    current_period_end: end,
    cancel_at: null,
    items: [{ id: `${id}-i`, product_code: id, plan_name: "Plan", removed_at: null }],
    ...extra,
  } as unknown as OrgSubscription;
}

// 4 Dec 2026 13:15 in the test's time zone.
const NOW = new Date(2026, 11, 4, 13, 15).getTime();
const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute).toISOString();

describe("renewals due", () => {
  it("counts everything shown with the same date the same way", () => {
    const subs = [sub("crm", at(2, 6, 44)), sub("hrms", at(3, 6, 14)), sub("books", at(3, 11, 23)), sub("learn", at(3, 14, 34))];
    const due = renewalsDue(subscriptionLines(subs), NOW);
    expect(due.map((l) => l.item.product_code)).toEqual(["crm", "hrms", "books", "learn"]);
    expect(calendarDaysUntil(due[0].ends, NOW)).toBe(29);
    expect(calendarDaysUntil(due[3].ends, NOW)).toBe(30);
  });

  it("stops at the 30th calendar day and leaves out the past", () => {
    const subs = [sub("in", at(3, 23, 59)), sub("out", at(4, 0, 1)), sub("gone", new Date(2026, 11, 4, 9).toISOString())];
    expect(renewalsDue(subscriptionLines(subs), NOW).map((l) => l.item.product_code)).toEqual(["in"]);
  });

  it("uses a trial's end only while it is a trial, and skips subscriptions set to cancel", () => {
    const wasTrial = sub("was", at(2, 9), { trial_ends_at: new Date(2026, 10, 1).toISOString() });
    const trial = sub("trial", at(20, 9), { status: "trialing", trial_ends_at: at(1, 9) } as Partial<OrgSubscription>);
    const cancelling = sub("cancel", at(2, 9), { cancel_at: at(2, 9) } as Partial<OrgSubscription>);
    expect(renewalDate(wasTrial)).toBe(at(2, 9));
    expect(renewalDate(trial)).toBe(at(1, 9));
    expect(renewalsDue(subscriptionLines([wasTrial, trial, cancelling]), NOW).map((l) => l.item.product_code)).toEqual(["trial", "was"]);
  });
});
