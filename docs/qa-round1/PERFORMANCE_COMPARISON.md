# QA round 1: performance comparison

## What can honestly be compared

| Metric | QA baseline (production, warm, single user) | This branch (local production build, scratch database) | Comparable? |
|---|---|---|---|
| Dashboard API calls on first load | 14, with `notifications` twice | **13, none twice** | Yes, as a count: the duplicate is gone (BUG-007) |
| Duplicate requests | 1 | **0** | Yes |
| Console errors | 0 | 0 | Yes |
| TTFB / DOMContentLoaded / load | 214 / 244 / 250 ms | Not measured | **No.** Local Windows machine vs. production behind Cloudflare. A number here would mislead. |
| Median / max API latency | 379 / 543 ms | Not measured | **No.** Same reason. |
| SSO journey | 5–8 s | Not touched | — |

## Server cost of the new fields

Each figure is reasoned from the code, not benchmarked.

| Field | Extra work per request |
|---|---|
| `remaining_allowance` | None: arithmetic on two values the response already computed |
| `subscriptions[]`, `subscription_counts` | None extra: the view already loaded the organization's subscriptions to pick `subscription`; it now serialises all of them (one per product) |
| `per_month_minor` | One integer division per card |
| `card_highlights` | Reads the product's content already in memory |
| `product.warnings` (Super Admin page only) | Plans, versions, features and prices for one product (a handful of queries); no per-plan query loops |

No database index, cache or infrastructure was added, and none was needed for these changes. The brief also says not to provision paid resources.

## To measure after a release (owner's call)

Repeat the QA team's dashboard load on production with the same tools: request count, TTFB, and median and max latency. Compare like for like.
