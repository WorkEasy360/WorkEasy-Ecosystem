# QA round 1: frontend changes

Next.js 16 / React 19 app in `frontend/`. Paths are relative to `frontend/src/`.

## New modules

| File | Purpose | Tests |
|---|---|---|
| `lib/initials.ts` | `personInitials(name, email)` and `initialsFor(nameOrEmail)`: the platform's one initials rule (BUG-009) | `lib/initials.test.ts` |
| `features/console/renewals.ts` | `renewalDate`, `calendarDaysUntil`, `subscriptionLines`, `renewalsDue`, `RENEWAL_WINDOW_DAYS`: one rule for the dashboard's count, "Next in N days" and list (BUG-005) | `features/console/renewals.test.ts` |
| `features/console/wallets/aiAllowance.ts` | `aiAllowanceLeft(ai)` (the server figure, else included − used) and `aiTile(ai)` (`{value, unit}`), never adding tokens to credits (BUG-004) | dashboard and wallet tests |
| `app/not-found.test.tsx` | The 404 page's metadata title and content (BUG-008) | itself |

## Changed

| Area | Files | Change |
|---|---|---|
| API client (BUG-007) | `lib/api/client.ts`, `vitest.setup.ts` | Identical in-flight GETs share one request (key: URL, organization, query; only without body, signal or custom headers). Each caller gets a `structuredClone` of the body. `resetInFlightRequests()` is used between tests. |
| API types | `lib/api/types.ts` (`StoreCardPrice`), `console.ts`, `controlPlane.ts`, `partnerPanel.ts`, `public.ts`, `orgAccount.ts` | One `StoreCardPrice` type (adds optional `per_month_minor`) replaces four identical inline types. `ai_credits` gains optional `remaining_allowance`, `allowance_unit`, `credit_unit`. New `PlanWarning`, plus `warnings?` on the managed product. |
| Dashboard (BUG-004, BUG-005) | `features/console/UserDashboard.tsx`, `.module.css` | Renewals from `renewals.ts`. AI tile shows the allowance left with "AI tokens left · N credits" under it. Wallet rows may shrink (no overflow past the card). |
| Wallets (BUG-004) | `features/console/wallets/WalletScreens.tsx` | AI cards: "Allowance left this month" (of N AI tokens), "Credit balance", "Used this month", "Purchased credits". Facts add "Left this month". |
| Store (BUG-003, BUG-008) | `features/store/ProductCard.tsx` (`cardLines`), `Checkout.tsx`, `StoreCatalog.tsx`, `ProductDetails.tsx` | Card lines from `card_highlights` (else highlights, at most 3), also in the checkout summary. Tab titles "Store · WorkEasy360" and "<product> · WorkEasy360" in the console. |
| Super Admin (BUG-001/002) | `features/controlplane/productmanager/ProductDetail.tsx`; `kit/Kit.module.css` | "Plans worth a second look (N)" alert beside the publish checklist, never blocking. A stretched card keeps its content at the top. |
| Titles (BUG-008) | `app/layout.tsx`, `app/not-found.tsx`, `kit/Layout.tsx` (`usePageTitle`) | "WorkEasy360"; 404 titled through Next.js `metadata`; `usePageTitle` restores the old title only if the tab still shows its own. |
| Brand casing (BUG-008) | 90 files (text, comments, tests) | "Workeasy360" → "WorkEasy360". `addpartner/model.ts` `EXISTING_ACCOUNT` changed together with the server message it matches. |
| Initials (BUG-009) | `kit/Layout.tsx` (`initialsOf`), `components/sidebar/SidebarShell.tsx`, `features/store/StoreShell.tsx`, `features/signin/ProductAccessChooser.tsx` | All use `lib/initials.ts`. Product monograms ("WC") keep their own function. |

## Updated tests (behaviour changed, nothing removed)

| Test | What changed |
|---|---|
| `user-dashboard.test.tsx` | The AI tile shows the figure and its unit line. |
| `wallets.test.tsx` | The new AI cards; a BUG-004 case. |
| `client.test.ts` | 4 new cases: shared request with separate copies; no reuse after it settles; no sharing across organization, query, POST or signal; a shared failure. |
| `partner-profile.test.tsx`, `partner-desk.test.tsx` | Adjusted to request sharing: a duplicate mount now sends one request. |
| `accounts-brand.test.tsx` and others | Brand casing. |

## Verified

| Check | Result |
|---|---|
| `tsc --noEmit` | 0 errors |
| `eslint src` | 0 errors (1 existing warning, `AccountsCenter.tsx`, not from this round) |
| `vitest run` | 118 files, 2,150 tests passed |
| `next build` | Succeeded |
| Browser check | See [INTEGRATION_TEST_REPORT.md](INTEGRATION_TEST_REPORT.md) |
