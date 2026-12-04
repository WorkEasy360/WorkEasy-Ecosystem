# Responsive design system

How every WorkEasy360 page fits the screen it is on, from a 320 px phone to a 3840 px display. Written 2026-12-03 for the owner's "Universal Software Responsive & Fit-to-Screen" brief. The rules live in `frontend/src/app/globals.css` (tokens and the responsive layer at its end) and in the shared shells. A new page inherits them when it uses the shells, the tokens and the primitives below. It does not need media queries of its own.

## Principles

- **Content decides the breakpoint.** A layout changes where its content stops fitting, not at a device width. Grids use `auto-fill` / `auto-fit` with a minimum cell width, so the number of columns follows the space actually available (with the sidebar open or folded, in split screen, at any zoom).
- **Zoom is never switched off.** There is no `maximum-scale` or `user-scalable=no`, and no `transform: scale()` or `zoom` to squeeze a page. Browser zoom changes the CSS width a page lays out at: a 1280 px window at 200 % lays out at 640 px. A layout that works at 640 px therefore works at 200 %.
- **Nothing scrolls the page sideways.** A wide block (a data table, a timeline) scrolls inside its own frame. The page never hides overflow to conceal a fault: the audit reports content that a full-width wrapper cuts off as a fault.
- **Text is never shrunk to fit.** Fluid sizes have a floor (the phone value). Below it, content wraps or stacks.
- **No JavaScript for layout.** Every rule is CSS: media queries, `clamp()`, grid and flex. The only script involved is the sidebar's open/fold state.

## Screen ranges tested

| Range | CSS width | What changes |
|---|---|---|
| Small phone | 320–479 | One column; drawer navigation; 44 px touch controls; 16 px form text (no zoom on focus) |
| Large phone | 480–767 | One or two columns of cards |
| Tablet | 768–1023 | Drawer navigation in the consoles; two columns |
| Small laptop | 1024–1279 | Sidebar beside the page; three columns of cards |
| Laptop | 1280–1535 | Full layout |
| Desktop | 1536–1919 | Body text starts to grow (14 → 16 px by 2560) |
| Full HD | 1920–2559 | More columns; consoles keep their sidebar width |
| 2K | 2560–3839 | Pages of data stop at `--w360-page-max` (1760 px) and centre |
| 4K / ultra-wide | 3840+ | As 2K. A 4K screen usually runs at 150–200 % OS scaling, which lays out at 1920–2560 |

## Tokens (`:root` in globals.css)

| Token | Value | Use |
|---|---|---|
| `--w360-fs-body` | `clamp(14px, 10.67px + 0.208vw, 16px)` | Console body text: 14 px up to 1600 px, 16 px at 2560 px |
| `--w360-fs-subhead` | `clamp(17px, …, 22px)` | Sub-headings |
| `--w360-fs-title` | `clamp(20px, …, 28px)` | Page titles: 20 px on a phone, 24 px on a laptop |
| `--w360-fs-kpi` | `clamp(22px, …, 32px)` | Dashboard figures |
| `--w360-gutter` | `clamp(12px, 4px + 2.4vw, 32px)` | A page's side padding |
| `--w360-section-gap` | `clamp(16px, 10px + 1.2vw, 32px)` | Space between sections |
| `--w360-container-max` | `clamp(1120px, 62vw, 1440px)` | Marketing / reading column |
| `--w360-page-max` | `1760px` | Widest a page of data grows before it centres |
| `--w360-card-min` / `--w360-field-min` | `260px` / `240px` | Smallest card / form field before a grid drops a column |
| `--w360-control-h` / `-sm` | 36 / 32 px; **44 / 40 px on touch screens** | Button, input and select height in the consoles |

The colour, radius, shadow and spacing tokens are unchanged.

## Primitives (global classes)

| Class | What it does |
|---|---|
| `.w360-auto-grid` | Cards in as many columns as fit at `--w360-grid-min` (default `--w360-card-min`); `--w360-grid-max-cols` caps the columns on very wide screens |
| `.w360-form-grid` + `.w360-span-all` | Form fields side by side while there is room, one per row on a phone; a full-row field |
| `.w360-cluster` | A row of buttons, chips or badges that wraps instead of overflowing |
| `.w360-scroll-x` | A wide block that scrolls in its own frame (give it `tabindex="0"` and a label when it scrolls) |
| `.w360-page` | Grows with the screen up to `--w360-page-max`, then centres |
| `.w360-container` | The reading/marketing column, with `--w360-gutter` padding |

Base rules every page gets: media (`img`, `video`, `iframe`…) never wider than its column; form controls never wider than their column; `pre` scrolls in its own frame; long words (e-mail addresses, URLs, ids) break instead of widening a phone screen; phones keep their text size when rotated.

## Shells

- **Consoles** (`components/sidebar/SidebarShell`: Super Admin, Partner, the customer's account, the Partner workspace). Full sidebar with labels from 1025 px, foldable to an icon rail. At 1024 px and below it becomes a drawer behind the menu button: focus moves into it, Esc and the backdrop close it. The page grid gives the content `minmax(0, 1fr)`, so the page takes the space the sidebar leaves, with the rail folded or not. Tables come from the console kit (`features/controlplane/kit`): they scroll in their own frame and fold their secondary columns into an expandable row on narrow screens. Sorting, filters, paging and bulk actions are kept.
- **Store** (`features/store/StoreShell`): sticky header with the two-column mega menu on a laptop and an accordion menu on a phone. `.container` fills its column up to 1240 px.
- **Sign-in pages** (2026-12-04, the owner's reference image "HRMS Login"). Admin, Partner, the customer portal's User Admin Panel and WorkEasy360 Accounts share one frame: `AuthSplitFrame` (`features/auth/AdminLogin.tsx`) with `SignInHero` (`features/auth/SignInHero.tsx`). The same frame is used by the password, sign-up, invitation and partner application pages.
  - Left: a green panel showing the logo, the portal's pill, a two-tone title ("WorkEasy360" + the portal's name in green), one tagline line and four features over green waves.
  - Right: a card with the logo and portal badge side by side, the form, a "Log In to …" button and three light-green tiles.
  - Each portal passes only its words, as a `SignInStory`.
  - Colours are the `--w360-signin-*` tokens in globals.css.
  - At 1024 px and below, the panel becomes a band above the card (logo, pill and title only). Below 480 px, the badge goes under the logo.
  - A partner's branded sign-in (`?brand=`) keeps the plain page, as does a product sign-in (`?resume=`) that reaches the Admin or Partner host. On Accounts, a product sign-in uses the Accounts design.
- **The public site**: centred cards and the `.w360-container` column.

## How it is checked

`scripts/responsive_check/audit.js` signs in as every kind of user (Super Admin, Reseller, Affiliate, White Label, a customer with a full and an empty organization) and a visitor. It walks every page their menus, tabs and tables reach, then resizes each page in place through 16 sizes: the brief's 12 devices, zoom at 80 / 125 / 150 / 200 % as the widths they lay out at, and landscape phones. It measures again with the sidebar folded. Faults it reports:

- sideways page scroll;
- content off screen or cut off by a full-width wrapper;
- clipped text;
- touch targets under 24 px;
- text under 12 px.

`summarize.js` compares two runs. See `docs/responsive/status.md` for the latest results.
