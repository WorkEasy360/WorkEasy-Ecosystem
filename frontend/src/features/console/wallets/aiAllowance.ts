import type { OrgWallets } from "@/lib/api/orgAccount";
import { formatNumber } from "@/features/controlplane/kit";

type Ai = OrgWallets["ai_credits"];

/** What is left of this month's free AI allowance, in AI tokens: the server's
 * figure, or included - used from an older server. null when none is included.
 * (QA BUG-004, 2026-12-04: the dashboard and the AI Credits page showed only the
 * purchased balance, "0", while the whole monthly allowance was unused.) */
export function aiAllowanceLeft(ai: Ai): number | null {
  if (ai.included_per_month === null) return null;
  if (typeof ai.remaining_allowance === "number") return ai.remaining_allowance;
  return Math.max(0, ai.included_per_month - ai.used_this_month);
}

/** The dashboard's AI figure and what it counts: the allowance left, with the
 * credit balance beside it in its own unit - the two are never added together. */
export function aiTile(ai: Ai): { value: string; unit: string } {
  const left = aiAllowanceLeft(ai);
  const credits = formatNumber(ai.balance);
  return left === null ? { value: credits, unit: "credits" } : { value: formatNumber(left), unit: `AI tokens left · ${credits} credits` };
}
