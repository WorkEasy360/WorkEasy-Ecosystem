# Store polish: "MNC level" Store and account dashboard (2026-12-03)

The owner's review of store.workeasy360.com and the User Admin dashboard, with a final brief (reference image): 2-column Products menu, the Store home rebuilt in the reference's section order, text links turned into buttons, and the content mistakes fixed.

Branch `feat/store-mnc-polish`, from the deployed `920ca18`.

## Data fixes (catalog.0019_store_content_fixes)

The worst problems were live catalog content, not code. A guarded data migration fixes them in place. Each change applies only where the field still holds the exact wrong value, keyed by product code. A value the Super Admin has edited since is left alone, and a database without these products (fresh install, tests) is untouched.

| Product | Fix |
|---|---|
| easybook | Tagline/summary said "WorkEasy Booking is an appointment management platform"; now accounting & billing. Name -> WorkEasy Books |
| easy_project | Tagline said "WorkEasy Operations is a workforce management platform"; highlights were workforce ones; now project management. Name -> WorkEasy Projects |
| easy_crm | Name -> WorkEasy CRM; plan `easy_crm_sample_starter` "Yearly Plan" priced per quarter -> "Quarterly Plan" |
| easy_helpdesk | Name -> WorkEasy Help Desk; "Workeasy Helpdesk"/"WorkEasy HelpDesk" spellings unified |
| booking, hrms | Names -> WorkEasy Booking, WorkEasy HRMS; "WorkEasy360 Booking/HRMS" in their text unified; plan "Yearly" -> "Yearly Plan" |
| lms | Name -> WorkEasy Learn; moved out of "Project Management" to "Learning & Training"; four highlights from its own description |
| categories | "Sales / CRM", "Finance / Accounting", "Projects / Operations", "HR" -> "Sales & CRM", "Finance & Accounting", "Projects & Operations", "HR & People"; the duplicate "Project Management" is removed once empty |

Presentation only: codes identify products everywhere; nothing that grants, prices or bills reads these fields. `Product.name` is what My Products and the dashboard show, so the names change there too.

Not changed (owner decisions): CRM, Books, Projects and Help Desk sell a Rs 0 monthly "Trial Plan" with more seats (and, for CRM, WhatsApp and AI allowances) than the paid plans. The product page now labels those allowances "free plan" and shows "Pay as you use" for paid plans. Raising paid limits or renaming those plans is a commercial decision.

## Store (code)

- **Home** (`StoreHome.tsx`): light-green hero ("One Marketplace for All Your / Business Software Needs"), the product list in the subtitle and as clickable chips around a WorkEasy360 hub, generated from the catalog. Then the category pills (no browser scrollbar, edge fade, arrow buttons), "Explore Our Business Software" with every product (the "Showing 6 of 7" limit is gone; 4/3/2/1 columns), Recharge and Partner banners, a 5-column benefits strip, How It Works (numbered cards with connectors), and Why Choose WorkEasy360 with a "Have Questions?" card.
- **Cards** (`ProductCard.tsx`): one icon set (`components/productGlyph.ts`, shared with the dashboard) instead of uploaded logos; three highlights; "Starts from"; two equal buttons. An owned product says "Owned" / "On trial" with **Open** and **Manage**, never "Sign In". Visitors see Free Trial / Start Free / Buy Now.
- **Header** (`StoreShell.tsx`): full search placeholder with Ctrl K; Products is a 560px two-column panel of tiles (All products on top, categories, "Browse all products"); any menu with 4+ entries is two columns; arrow keys, Esc, outside click.
- **Footer**: every product on sale (HRMS was cut off at five). Company registered name, CIN, GSTIN, address, phone and social links appear only once set in Super Admin, and payment methods only once the gateway reports them. Never a placeholder. Back-to-top button.
- **Product page** (`ProductDetails.tsx`): a held product shows "Current plan: X · renews DATE", its option and Compare column are marked Current, and there is no Upgrade CTA while it is selected. Other options say Change plan / Upgrade, with the same checkout links as before. Compare plans has a sticky header, tick/cross icons, "Most popular", "Pay as you use" and a period switch. There is a feature grid with icons, an integrations row, and a testimonials block (data-driven, hidden when empty). FAQ rows are full-width buttons; the gallery has arrows and no scrollbar; doc and app links are buttons; phones get a sticky buy bar.
- **Buttons**: `shell.ghost` variant, focus rings, press and busy states; View All Products, View Detailed Guide, View FAQs, Recharge Now and Join Partner Program are buttons.

"Add seats" on the product page was not built: the server refuses a held plan in the same period (`subscriptions.terms.decide`).

## Super Admin: company details (administration.0006_company_details)

Settings has a "Company details (Store footer)" card. It reuses the existing legal name and address, which now keeps line breaks, and adds CIN, GSTIN, support phone and https-only social links (LinkedIn, X, Facebook, Instagram, YouTube), all validated. `GET public/site` returns them as `company`. The migration is additive.

## User Admin

- My Products card: markdown descriptions shown as plain text (`plainSummary`); the shared icon set (the blank HRMS box is fixed); one primary, "Manage", and a ⋯ menu (View details, Sign-in preference).
- Sign-in sentences rewritten in plain language.
- Stat cards: an even grid for 1-5 cards, no orphan "Renewals Due"; skeletons while loading.
- Header: name and role only, org name truncated with a tooltip and moved into the account menu; "User Admin" label -> "My Account".

## Untouched

Checkout, payment, order placement, trials, SSO/launch and routes. The product page builds the same checkout and trial links; only labels and the current-plan state changed.

## Verification

Release run on `7866b20`:

- Frontend: vitest 2132/2132; `tsc` and eslint clean.
- Backend (isolated test DB, the selection touched by this change): 1329 passed. The first run had 1 failure, the catalog architecture rule (the migration named product codes). The replacements moved to `0019_store_content_fixes.json`, and the rerun of the affected selection passed 95/95. The 7 thread-based concurrency tests error in a shared run (their connections block teardown); each passed on its own (7/7).
- `makemigrations --check` clean; detect-secrets shows only the existing audited hash.

## Deployment

2026-12-03 15:28 UTC, release `20261203T152759Z-7866b20` on the shared host (SSM `WE360-Deploy-workeasy`, 36 s, delta images verified file-for-file against full builds).

- Pre-deploy backup: `s3://we360-prod-backups-993191529937/predeploy/workeasy/20261203T152807Z`.
- Applied `administration.0006_company_details` and `catalog.0019_store_content_fixes`.
- Live check: the public catalog shows the seven WorkEasy names, the Books and Projects descriptions fixed, categories Sales & CRM / Finance & Accounting / Projects & Operations / HR & People / Learning & Training (no "Project Management"), CRM "Quarterly Plan", HRMS "Yearly Plan". store.workeasy360.com serves the new home.
- Rollback: `WE360-Rollback-workeasy` to `20261202T194656Z-920ca18`. Both migrations can stay (one additive, one data-only).

Owner steps: fill Settings → Company details (all empty in prod, so the footer shows none yet); payment badges appear once the gateway is live; decide whether trial plans should keep more seats than paid plans.
