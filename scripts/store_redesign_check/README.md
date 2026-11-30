# Real-browser check: the Store redesign (ADR-079)

What a real browser shows of the owner's Store redesign brief (30 November 2026) on the real host layout. Not part of CI.

`redesign_check.js` covers:

- **A visitor.** The compact home: the hero's words, buttons and benefits; categories that come from the catalog; six compact cards three across beside the Recharge and Partner cards; five benefits; four steps and the guide link.
  - At 360, 390, 768, 1024, 1440 and 1920 px: a screenshot, hero and card heights, the number of product columns, whether the promotions sit beside the products, and no sideways scroll.
  - axe WCAG 2.1 A/AA at 1440 and 390 px, and one h1.
  - Category filtering and search without a page load, the empty state and Clear filters.
  - The card's actions from the public catalog (Start Free, Coming Soon), and every header, home and footer link answering.
- **The owner of an organization with nothing yet.**
  1. Start Free on a card, then sign in at the checkout.
  2. The no-cost checkout: Activate Free Plan creates one fulfilled order with nothing charged.
  3. The confirmation shows the product's own server-decided next step: Sign in, Setting Up, or connecting.
  4. The home card does the same.
  5. Sign In asks the launch endpoint and leaves for the product's own sign-in.
- **Super Admin, through the API the Product Manager uses.**
  - The accent, Best for Teams and Featured show on the Store.
  - A new product, announced in a new category, appears with no frontend change.
  - Unlisting it removes the product and its now-empty category.

## Setup

It uses the same stack as `scripts/store_domain_check`:

- the scratch database made by its `prepare.py`;
- the backend on 8011;
- the production build behind `edge.js` on 8088;
- headless Chrome, driven by `puppeteer-core` installed in a scratch directory.

The journeys buy, so re-create the database before every run. Run `store_domain_check/browser_check.js` (the regression run) on a database of its own first.

```
# Git Bash, repository root; edge.js running on 8088; backend + `next start` as in store_domain_check/README.md
NODE_PATH=<scratch>/pptr/node_modules AXE_PATH=<axe.min.js> CHECK_PASSWORD=<seed's> \
  IDS='{"slug": "uap-acme-enterprises", "beta": "uap-beta-labs"}' EDGE=127.0.0.1:8088 OUT=<dir> \
  node scripts/store_redesign_check/redesign_check.js
```

## Output

`OUT` receives:

- `home-<width>.png` for each tested width;
- `home-search-empty.png`, `start-free-checkout-1440.png`, `start-free-complete-1440.png`, `home-signed-in-1440.png` and `home-new-product-1440.png`;
- `redesign-report.json`, which holds every check and the layout measurements.
