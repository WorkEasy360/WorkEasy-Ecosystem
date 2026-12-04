# Responsive & fit-to-screen: status

Owner's brief "Universal Software Responsive & Fit-to-Screen Optimization", 2026-12-03/04. Branch `feat/responsive-fit`: built and tested from `6044d94`, then rebased onto `c9c4760`, the release live on 2026-12-04. The rebase brings in no file this work touches. The design rules are in [design-system.md](design-system.md).

**Verdict: PASS for layout in Chrome, Edge and Firefox.**

- On every audited page, at all 16 sizes: nothing scrolls sideways, nothing is cut off, no text is clipped, no text is under 12 px.
- All 57 menu and popup checks pass.
- 2,132 unit tests pass.

Two items stay open: links that sit inside text (sentences, feed lines, tables) and native checkboxes, which are under 24 px (see "Remaining"); and Safari, which cannot run on Windows.

## How it was tested

Real browsers against a production build (`next build` + `next start`) with a seeded database, behind a local stand-in for the edge so every portal runs on its real host name (`store.`, `admin.`, `partner.`, `app.`, `auth.`).

- `scripts/responsive_check/audit.js` signs in as each kind of user:
  - Super Admin;
  - Reseller, Affiliate and White Label partners;
  - a customer, with one organization full and one empty, so empty states are covered;
  - a visitor.

  It walks every page reached from their menus, sub-tabs and table rows: 263 distinct pages, 277 page visits counting the folded-rail pass, 3,712 measurements. Each page is loaded once, then resized in place through every size, which is also the window-resize test. The pages with a sidebar are measured again with the rail folded.
- Sizes: 320×568, 375×667, 390×844, 768×1024, 844×390 (landscape), 1024×768, 1280×720, 1366×768, 1440×900, 1536×864, 1920×1080, 2560×1440, 3840×2160. Browser zoom is tested as the width it lays out at: 80 % of 1280 = 1600, 125 % = 1024, 150 % = 853, 200 % = 640. Split screen is the same as a narrower window: half of 1920 is 960, inside the tablet range.
- At each size it records:
  - sideways page scroll;
  - content off screen, or cut off by a full-width wrapper (an `overflow: hidden` that hides a fault counts as a fault);
  - clipped text;
  - targets under 24 px (WCAG 2.5.8);
  - text under 12 px;
  - console errors.
- `scripts/responsive_check/overlays.js` opens the things that open on top of a page:
  - the Store's phone menu and mega menu;
  - the account menu;
  - notifications;
  - the Create menu;
  - the console drawer;
  - the Add partner dialog.

  It opens each one at 320, 390, 768, 1024 and 1366 px and checks that it fits the window and closes with Esc.
- Browsers:
  - Chrome: the full audit;
  - Edge: the quick audit (15 pages per persona at 320, 390, 768, 1024, 1366, 1920 and 2560 px);
  - Firefox 157: the same quick audit;
  - Safari: not available on Windows, not tested.
- Unit tests, type check and lint: see "Regression".

## Results

| | Before | After |
|---|---|---|
| Measurements | 3,712 | 3,712 |
| Sideways page scroll | 13 | **0** |
| Content off screen / cut off | 67 | **0** |
| Clipped text | 0 | 0 |
| Has a target under 24 px | 2,654 | 249 |
| Has text under 12 px | 162 | **0** |
| Console errors / page failures | 0 / 0 | 0 / 0 |

Each count is measurements (a page at one size) with at least one such fault. The "before" run used an earlier version of the audit. That version also counted two kinds of false positive, which were removed from the audit later:

- links stretched over a card with `::after`;
- screen-reader labels parked at -9999 px.

So the off-screen and target "before" numbers are somewhat high. The sideways-scroll and cut-off faults listed below were real; each was reproduced and fixed.

Edge and Firefox, quick audit of the final build (870 measurements each):

| | Edge | Firefox |
|---|---|---|
| Sideways scroll | 0 | 0 |
| Off screen | 0 | 0 |
| Clipped text | 0 | 0 |
| Text under 12 px | 0 | 0 |
| Small target | 26 | 28 |
| Console errors | 0 | 0 |

Firefox's first run found the sign-in form fault (item 10 below). Overlays (Chrome): 57 of 57 fit the window at 320, 390, 768, 1024 and 1366 px, and every one closes with Esc.

## Issues found and fixed

1. **Store, every phone (live in production).** `.container` sat in a column flex parent and took its content's width (1240 px). On a phone the product cards, the search box and the section text ran off the right edge, with the Buy and View Details buttons cut off. The shell's `overflow-x: clip` hid it, so the page did not scroll and the content was simply cut. Fix: the container fills its column (`width: 100%`, up to 1240 px). The same fix is on `fix/store-phone-container-live` (5683fdd) as a production hotfix.
2. **Store header, 961–1180 px (tablet landscape, small laptop, 150 % zoom).** The full header needed 1,181 px, so the Sign In / Get Started buttons were pushed off screen and the page scrolled 143 px sideways at 768, 844 and 853 px. Fix:
   - the phone header now applies up to 1023 px;
   - from 1024 to 1279 px the logo shows only its mark;
   - the search box can narrow to 200 px.
3. **Partner sub-tabs (regression from 4a97b2a).** The styles for `ModuleNav`'s `.pages`/`.page` were deleted while the partner panel's `SubNav` still used them. Its tabs showed as bare 18 px links run together: "Approved / Reselling (1)Explore Products (10)My Requests". Restored.
4. **Customer pages at 200 % zoom (640 px).** An organization's slug in `.nowrap` pushed the card 20 px past the window. On a phone the slug now wraps.
5. **Info (i) tooltips at a phone's right edge.** The hidden tooltip text sat 1 px outside the window, and an open tooltip, centred on the (i), ran half off screen. The hidden text is now kept inside its wrapper, and an open tip moves sideways just enough to stay inside the window.
6. **Touch targets.** Links in footers, breadcrumbs, cards, tables, panels, policy lists and sign-in cards, as well as sort buttons and info buttons, were 15–22 px tall. They are now at least 24 px (WCAG 2.5.8). On a touch screen, console buttons and inputs are 44 / 40 px.
7. **Text under 12 px.** Badges, card meta and footer notes at 10.5–11.5 px were raised to 12 px.
8. **Phone forms.** On a touch screen, inputs use 16 px text, so iOS no longer zooms the page when a field gets focus.
9. **Notifications panel on phones (Super Admin and the customer's console).** The panel hung from the bell's right edge. The bell sits mid-bar, so on a 320–390 px phone up to 120 px of the panel was off the left of the screen. Below 768 px it now hangs from the top bar and spans it.
10. **Sign-in pages in Firefox at 320 px.** The form's grid column took the inputs' intrinsic width, which Firefox measures wider than Chrome. Admin, Partner and app sign-in scrolled 49 px sideways. The column is now `minmax(0, 1fr)`.
11. **Console cards at 320 px.** A card body's implicit grid column grew to fit the 280 px search box. On Diagnostics this pushed the page 1 px sideways. Card bodies now have one `minmax(0, 1fr)` column.

### Shared foundation (what new pages inherit)

- Fluid type and spacing tokens.
- Gutter, page-width and container tokens.
- The `.w360-auto-grid`, `.w360-form-grid`, `.w360-cluster`, `.w360-scroll-x` and `.w360-page` primitives.
- Base rules: media and form controls never wider than their column, long words break, `pre` scrolls in its own frame.

See [design-system.md](design-system.md).

### Checked and already fine (no change needed)

- **Console shell:** drawer at ≤1024 px (focus moves into it; Esc and the backdrop close it), foldable rail, `minmax(0,1fr)` content.
- **Kit tables:** scroll in their own frame, and secondary columns fold into an expandable row.
- **Dashboard grids:** `auto-fill`.
- **Dialogs:** scroll inside themselves.
- **Zoom:** no `user-scalable=no` or `maximum-scale` anywhere.

## Before / after

| | Before | After |
|---|---|---|
| Store, 390 px phone | ![](screenshots/store-390-before.jpg) | ![](screenshots/store-390-after.jpg) |
| Store, 768 px tablet | ![](screenshots/store-768-before.jpg) | ![](screenshots/store-768-after.jpg) |
| Partner Store Console sub-tabs, 1366 px | ![](screenshots/partner-subnav-1366-before.jpg) | ![](screenshots/partner-subnav-1366-after.jpg) |
| Notifications, 390 px phone | ![](screenshots/notifications-390-before.jpg) | ![](screenshots/notifications-390-after.jpg) |

All screenshots (390, 768, 1366 and 2560 px for every audited page) are kept outside the repository, in the check's output folder.

## Files changed

28 frontend files (394 lines added, 45 removed), no new dependency, no backend change.

- **Foundation:** `app/globals.css` (fluid tokens, responsive layer, primitives).
- **Store:**
  - `store/Store.module.css` (container, header breakpoints, footer and crumb targets);
  - `StoreShell.tsx` and `components/brand/Logo.tsx` / `Logo.module.css` (logo mark from 1024 to 1279 px);
  - `ProductCard`, `ProductPage`, `StoreHome`, `StorePages`, `CheckoutPage` and `storefront/StoreBrowser` module CSS (12 px text floor, 24 px targets).
- **Console kit:**
  - `kit/Kit.module.css` (card body column, tooltip, table and link targets, filter chips);
  - `kit/Tooltip.tsx` (an open tip stays inside the window);
  - `ModuleNav.module.css` (restored sub-tabs);
  - `AdminTopbar.module.css`, `AdminTopbar.tsx` and `launcher/OrgTopbar.tsx` (notifications panel on phones);
  - `AdminPayments.module.css`.
- **Consoles and partner panel:** `console/ConsoleScreens`, `console/UserDashboard`, `console/wallets/Wallets`, `account/AccountOverview` and `partnerpanel/PartnerPanel` module CSS; `productmanager/publisher/Publisher.module.css`.
- **Sign-in and site:** `auth/AdminLogin.module.css` (form column), `auth/PartnerLogin.module.css`, `site/Site.module.css`, `app/organizations/select/page.tsx`.
- **New:**
  - `docs/responsive/` (this file, design-system.md, screenshots);
  - `scripts/responsive_check/` (audit.js, overlays.js, summarize.js, firefox-proxy.js).

## Regression

Final code, 2026-12-04:

- `vitest run`: 115 files, **2,132 tests passed**.
  - An earlier run, made while the Chrome audit shared the machine, had one timing failure in `admin-console.test.tsx`. That file then passed on its own (40/40), and the final full run passed.
- `tsc --noEmit`: clean.
- `eslint .`: 0 errors. One warning, already present in `AccountsCenter.tsx`, a file this work does not touch.
- `next build`: succeeded.
- Every audit visit loaded with status 200, with no page failure and no console error in any of the three browsers.
- Nothing was removed: no feature, page, column or action. Sorting, filters, paging, bulk actions, dialogs and the drawer were all exercised by the audits.

## Remaining

- **Small targets (249 of 3,712 measurements).** What is left:
  - native checkboxes (13 px; their text labels are also clickable);
  - links inside a sentence or a feed line ("Open this partner's page", "New customer: …", a customer's name in a table cell, "View all");
  - one-digit stat links that are 28 px tall but 13 px wide;
  - category chips 20 px wide.

  WCAG 2.5.8 exempts inline links and allows targets with 24 px of spacing. Each of these sits in a sentence or has that spacing, so none was enlarged at the cost of the layout.
- **Safari / iOS** was not tested (no Safari on Windows). The CSS used is supported there: `clamp()`, `min()`, `minmax()` and `:where()`. The 16 px input rule exists for iOS.
- **Charts** draw with `<canvas>`. They were checked for size only, not for their inner text.
- **Deploy.** DEPLOYED 2026-12-04 06:48 UTC as release `20261204T064818Z-ab62b76`:
  - SUCCESS in 28 s;
  - frontend only, a verified delta from the live frontend image; backend unchanged;
  - no migrations;
  - pre-deploy backup `s3://we360-prod-backups-993191529937/predeploy/workeasy/20261204T064826Z`;
  - rollback: `WE360-Rollback-workeasy` to `20261203T174151Z-c9c4760`.

  This release includes the phone Store fix, so the separate hotfix (5683fdd) was not needed. Checked live afterwards: on store.workeasy360.com nothing is cut off or scrolls sideways at 320, 390, 768 or 1024 px, and app, admin and partner sign-in answer 200.
