/**
 * One icon per product, everywhere a product is drawn as an icon (the Store's
 * hero chips and cards, its menus, the User Admin dashboard and My Products) -
 * 2026-12-03, the Store polish brief: "one consistent icon system for all
 * products". The icon is picked from the product's own words (name, title,
 * category, the Product Manager's icon key), never from a product code, so a
 * product the Super Admin adds later gets a fitting icon with no code change.
 *
 * The names are `components/sidebar/icons` names: the same stroke, size and
 * colour treatment as the rest of the interface.
 */

const RULES: [RegExp, string][] = [
  // Booking before books: "booking" contains "book".
  [/\bbooking|appointment|schedul|calendar/i, "calendar"],
  [/help ?desk|support|ticket|headset/i, "headset"],
  [/\bcrm\b|sales|lead|pipeline/i, "chart"],
  [/\bbooks?\b|easybook|account|invoice|financ|billing|\bgst\b|receipt/i, "receipt"],
  [/project|task|operation|\bboard\b/i, "columns"],
  [/\bhrms?\b|\bhr\b|people|payroll|attendance|employee/i, "users"],
  [/\blms\b|learn|course|training|academy|educat/i, "book"],
  [/market|campaign|megaphone/i, "megaphone"],
  [/chat|whatsapp|messag|communicat/i, "chat"],
  [/\bai\b|bot|gpt|intelligen/i, "sparkles"],
  [/customers?/i, "users"],
];

export interface GlyphSource {
  name?: string | null;
  title?: string | null;
  display_name?: string | null;
  category?: string | null;
  icon?: string | null;
}

/** The sidebar icon name for a product; `"box"` when nothing fits. */
export function productGlyph(item: GlyphSource): string {
  // The names first: a product's category or old icon key can be a poor fit
  // (an icon key of "book" on a Help Desk), its name rarely is.
  const named = `${item.title ?? ""} ${item.name ?? ""} ${item.display_name ?? ""}`;
  for (const [re, icon] of RULES) if (re.test(named)) return icon;
  const described = `${item.category ?? ""} ${item.icon ?? ""}`;
  for (const [re, icon] of RULES) if (re.test(described)) return icon;
  return "box";
}

/** A product's short name for tight places (the hero's chips): its title
 * without the platform's prefix - "WorkEasy CRM" is "CRM". */
export function productShortName(title: string): string {
  return title.replace(/^(workeasy\s*360|workeasy|easy)\s*/i, "").trim() || title;
}
