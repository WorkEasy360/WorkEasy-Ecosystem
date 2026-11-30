// Real-browser check: the Store redesign (ADR-079, owner brief of 30 Nov 2026).
//
// Runs against the same stack as scripts/store_domain_check (scratch database seeded
// by its prepare.py, a real backend, the production frontend build behind edge.js,
// headless Chrome). Re-create the database before every run: the journeys buy.
//
//   A. a visitor: the compact home - hero, categories, six compact cards at three
//      across beside the promotions, benefits, four steps - at 360 / 390 / 768 /
//      1024 / 1440 / 1920 px (screenshots, card and section heights, columns, no
//      sideways scroll), axe, one h1, filtering without a page load, search, empty
//      state, the card's actions from the public catalog, every header and footer
//      link answering;
//   B. the owner of an organization with nothing yet: Start Free from the card ->
//      sign in -> the no-cost checkout -> activation -> the confirmation shows the
//      product's own server-decided action, and the home card says so too; Sign In
//      asks the launch endpoint and leaves for the product's sign-in;
//   C. Super Admin (the API the Product Manager uses): the card's accent and Best for
//      Teams appear on the Store; a new product added and announced appears in its
//      own new category; unlisting it removes it - no frontend change.
//
// NODE_PATH=<pptr>/node_modules AXE_PATH=<axe.min.js> CHECK_PASSWORD=<seed's>
//   IDS='<the SEED json>' EDGE=127.0.0.1:8088 OUT=<dir> node scripts/store_redesign_check/redesign_check.js

const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

const PASSWORD = process.env.CHECK_PASSWORD;
const IDS = JSON.parse(process.env.IDS);
const EDGE = process.env.EDGE || "127.0.0.1:8088";
const OUT = process.env.OUT || ".";
const AXE = fs.readFileSync(process.env.AXE_PATH, "utf8");
const HOSTS = ["admin", "partner", "app", "auth", "api", "store"].map((p) => `${p}.workeasy360.com`);
const STORE = "http://store.workeasy360.com";
const ADMIN = "http://admin.workeasy360.com";
const OWNER = "manoj@uap-acme.dev";
const STAFF = "staff@eco.test";
// The organization that activates: the owner's second one, with no subscription yet.
const BUYER = IDS.beta;
const WIDTHS = [360, 390, 768, 1024, 1440, 1920];

const report = { checks: [], csp: [], consoleErrors: [], apiErrors: [], measures: {} };
function check(name, ok, detail = "") {
  report.checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 500) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${String(detail).slice(0, 300)}` : ""}`);
}

function watch(page) {
  page.on("console", (msg) => {
    const t = msg.text();
    if (/Content Security Policy|Refused to/i.test(t)) report.csp.push(`${page.url()} ${t}`);
    else if (msg.type() === "error" && !/Failed to load resource: the server responded with a status of (401|403|404|409)/.test(t))
      report.consoleErrors.push(`${page.url()} ${t}`);
  });
  page.on("response", (res) => {
    if (res.url().includes("/api/") && res.status() >= 500) report.apiErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`);
  });
}

const settle = (page) => page.waitForNetworkIdle({ idleTime: 500, timeout: 20000 }).catch(() => {});
async function go(page, url) {
  const res = await page.goto(url, { waitUntil: "domcontentloaded" });
  await settle(page);
  return res;
}
const waitText = (page, needle, timeout = 30000) =>
  page.waitForFunction((t) => document.body && document.body.innerText.includes(t), { timeout }, needle);
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function axe(page) {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return r.violations.map((v) => `${v.id}: ${v.nodes.length} (${v.nodes[0]?.target?.join(" ")})`);
  });
}
async function api(page, method, url, body, headers = {}) {
  return page.evaluate(
    async (m, u, b, h) => {
      const csrf = document.cookie.split("; ").find((c) => c.startsWith("w360_csrf="))?.split("=")[1] ?? "";
      const res = await fetch(u, {
        method: m,
        headers: { "content-type": "application/json", "X-CSRFToken": csrf, ...h },
        body: b ? JSON.stringify(b) : undefined,
        credentials: "include",
      });
      let json = null;
      try {
        json = await res.json();
      } catch {
        /* not JSON */
      }
      return { status: res.status, json };
    },
    method,
    url,
    body,
    headers,
  );
}

/** What the home's layout measures at the current width. */
function measure(page) {
  return page.evaluate(() => {
    const box = (el) => (el ? Math.round(el.getBoundingClientRect().height) : null);
    const grid = document.querySelector("#products ul");
    const cards = grid ? [...grid.children].filter((li) => li.querySelector("h3")) : [];
    const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length : 0;
    const aside = document.querySelector('#products aside[aria-label="More from the Store"]');
    const main = document.querySelector("#products > div");
    const beside = aside && main ? aside.getBoundingClientRect().left >= main.getBoundingClientRect().right - 1 : false;
    return {
      hero: box(document.querySelector('section[aria-labelledby="store-hero-title"]')),
      products: box(document.querySelector("#products")),
      productGrid: box(grid),
      cards: cards.map((c) => box(c)),
      cardCount: cards.length,
      columns,
      sidebarBeside: beside,
      doc: document.documentElement.scrollHeight,
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: true,
    args: [
      `--host-resolver-rules=${HOSTS.map((h) => `MAP ${h} ${EDGE}`).join(",")}`,
      "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable",
      `--unsafely-treat-insecure-origin-as-secure=${HOSTS.map((h) => `http://${h}`).join(",")}`,
      "--no-first-run",
      "--force-color-profile=srgb",
    ],
    defaultViewport: { width: 1440, height: 900 },
  });
  const shot = (page, name, fullPage = true) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage }).catch(() => {});
  try {
    // ================================================================ A. a visitor
    const guest = await browser.createBrowserContext();
    const page = await guest.newPage();
    watch(page);
    await go(page, `${STORE}/`);
    const catalog = (await api(page, "GET", "/api/v1/public/store")).json;
    const products = catalog?.products ?? [];
    const available = products.filter((p) => p.status === "available");
    const soon = products.filter((p) => p.status === "coming_soon");
    check("the public catalog answers with products", products.length > 0, products.map((p) => `${p.code}:${p.status}`).join(","));

    await waitText(page, "All Your Business Apps");
    await page.waitForSelector('#products a[aria-label^="View details: "]', { timeout: 30000 });
    const h1 = await page.$$eval("h1", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim()));
    check("one h1: All Your Business Apps in One Platform", h1.length === 1 && h1[0] === "All Your Business Apps in One Platform", h1.join(" | "));
    const text = await bodyText(page);
    check(
      "the hero's words, two buttons and four benefits",
      /Run your business with CRM, Books, Projects, HelpDesk, LMS and more — all in one place\./.test(text) &&
        /Explore Products/.test(text) &&
        /How It Works/.test(text) &&
        /One account for every product/.test(text) &&
        /Flexible subscription plans/.test(text) &&
        /Secure, verified checkout/.test(text),
    );
    const pills = await page.$$eval('nav[aria-label="Product categories"] button', (els) => els.map((e) => e.textContent.trim()));
    const facetCats = (catalog?.facets?.categories ?? []).filter((c) => c.count > 0).map((c) => c.label);
    check("categories come from the catalog: All Products + every category with a product", JSON.stringify(pills) === JSON.stringify(["All Products", ...facetCats]), pills.join(","));
    const promos = await page.$$eval('aside[aria-label="More from the Store"] h2', (els) => els.map((e) => e.textContent.trim()));
    check("the promotional column: Recharge & Buy Credits, Become a Partner", promos.join("|") === "Recharge & Buy Credits|Become a Partner", promos.join("|"));
    const benefits = await page.$$eval('ul[aria-label="Why the WorkEasy360 Store"] strong', (els) => els.map((e) => e.textContent.trim()));
    check("five benefits", benefits.length === 5 && benefits.includes("Unified Ecosystem") && benefits.includes("Easy Activation"), benefits.join(","));
    const steps = await page.$$eval("#how-it-works ol > li", (els) => els.length);
    const guide = await page.$eval("#how-it-works a", (a) => a.getAttribute("href")).catch(() => "");
    check("How It Works: four steps and View Detailed Guide", steps === 4 && guide === "/store/help#purchase", `${steps} ${guide}`);

    // The layout at every width the brief names.
    for (const w of WIDTHS) {
      await page.setViewport({ width: w, height: 900 });
      await new Promise((r) => setTimeout(r, 400));
      const m = await measure(page);
      report.measures[w] = m;
      await shot(page, `home-${w}`);
      check(`${w}px: no sideways scroll`, m.sideways <= 0, m.sideways);
      const want = w >= 900 ? 3 : w >= 600 ? 2 : 1;
      check(`${w}px: ${want} product column(s)`, m.columns === want, m.columns);
      if (w >= 1200) check(`${w}px: the promotions sit beside the products`, m.sidebarBeside, "");
      if (w >= 1024) check(`${w}px: hero 240-300px tall`, m.hero >= 240 && m.hero <= 300, m.hero);
      if (w >= 1024) check(`${w}px: cards 210-260px tall and equal in a row`, m.cards.every((h) => h >= 210 && h <= 260) && new Set(m.cards.slice(0, 3)).size === 1, m.cards.join(","));
      check(`${w}px: at most six products before View All`, m.cardCount <= 6, m.cardCount);
    }
    await page.setViewport({ width: 1440, height: 900 });
    const violations = await axe(page);
    check("home at 1440: axe WCAG 2.1 A/AA clean", violations.length === 0, violations.join("; "));
    await page.setViewport({ width: 390, height: 844 });
    await new Promise((r) => setTimeout(r, 300));
    const violations390 = await axe(page);
    check("home at 390: axe WCAG 2.1 A/AA clean", violations390.length === 0, violations390.join("; "));
    await page.setViewport({ width: 1440, height: 900 });

    // The card's actions for a visitor, from the public catalog.
    const actions = await page.$$eval("#products > div > ul > li", (els) =>
      els.map((li) => ({
        title: li.querySelector("h3")?.textContent.trim(),
        links: [...li.querySelectorAll("a, button, span[aria-disabled]")].map((a) => ({ label: a.getAttribute("aria-label") || a.textContent.trim(), href: a.getAttribute("href") })),
      })),
    );
    const freeCard = available.find((p) => (p.plans ?? []).some((pl) => pl.kind === "standard" && pl.prices.some((x) => x.amount_minor === 0)) && !p.trial?.available);
    if (freeCard) {
      const card = actions.find((a) => a.title === freeCard.title);
      const start = card?.links.find((l) => l.label === `Start Free: ${freeCard.title}`);
      check(`visitor: ${freeCard.title} offers Start Free, straight to its no-cost plan's checkout`, start && /^\/store\/checkout\?plan=[0-9a-f-]{36}&interval=/.test(start.href), JSON.stringify(card?.links));
    }
    for (const p of soon) {
      const card = actions.find((a) => a.title === p.title);
      if (!card) continue;
      check(`visitor: ${p.title} (Coming Soon) has no purchase action`, !card.links.some((l) => /^(Try Free|Start Free|Buy Now):/.test(l.label || "")) && card.links.some((l) => l.label === "Coming Soon"), JSON.stringify(card.links));
    }
    check("every card: exactly two actions side by side (primary + View Details)", actions.every((a) => a.links.filter((l) => l.label !== a.title).length === 2), JSON.stringify(actions.map((a) => a.links.length)));

    // Filtering and search without a page load.
    await page.evaluate(() => (window.__sameDocument = true));
    const someCategory = facetCats.find((c) => products.filter((p) => p.category === c).length < products.length) ?? facetCats[0];
    await page.evaluate((label) => [...document.querySelectorAll('nav[aria-label="Product categories"] button')].find((b) => b.textContent.trim() === label).click(), someCategory);
    await new Promise((r) => setTimeout(r, 300));
    const shownTitles = await page.$$eval("#products > div > ul > li h3", (els) => els.map((e) => e.textContent.trim()));
    const expected = products.filter((p) => p.category === someCategory).map((p) => p.title);
    check(`category "${someCategory}" filters in place`, JSON.stringify(shownTitles.sort()) === JSON.stringify(expected.sort()) && (await page.evaluate(() => window.__sameDocument === true)), shownTitles.join(","));
    const pressed = await page.$eval('nav[aria-label="Product categories"] button[aria-pressed="true"]', (b) => b.textContent.trim());
    check("the chosen category is highlighted", pressed === someCategory, pressed);
    await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Product categories"] button')][0].click());
    const searchFor = (available[0]?.highlights ?? [])[0]?.split(" ")[0] || available[0]?.title.split(" ").pop();
    await page.type('#products input[type="search"]', searchFor);
    await new Promise((r) => setTimeout(r, 300));
    const count = await page.$eval("#products p[aria-live]", (p) => p.textContent.trim());
    check(`search "${searchFor}" counts its results`, /\d+ products? for “/.test(count), count);
    await page.click('#products input[type="search"]', { clickCount: 3 });
    await page.type('#products input[type="search"]', "zzqq-no-such-product");
    await waitText(page, "No product matches that");
    await shot(page, "home-search-empty", false);
    await page.evaluate(() => [...document.querySelectorAll("#products button")].find((b) => /Clear filters/.test(b.textContent)).click());
    await new Promise((r) => setTimeout(r, 300));
    const cleared = await page.$$eval("#products > div > ul > li h3", (els) => els.length);
    check("Clear filters brings the products back", cleared === Math.min(6, products.length) && (await page.evaluate(() => window.__sameDocument === true)), cleared);

    // Every header menu, footer and home link answers.
    const links = await page.evaluate(() =>
      [...new Set([...document.querySelectorAll("header a[href], footer a[href], main a[href]")].map((a) => a.getAttribute("href")))].filter((h) => h.startsWith("/")),
    );
    const broken = [];
    for (const href of links) {
      const status = await page.evaluate(async (u) => (await fetch(u, { redirect: "manual" })).status, href);
      if (status >= 400) broken.push(`${href} ${status}`);
    }
    check(`all ${links.length} header, home and footer links answer`, broken.length === 0, broken.join(", "));

    // ================================================================ B. the owner, Start Free
    if (freeCard) {
      const owner = await browser.createBrowserContext();
      const op = await owner.newPage();
      watch(op);
      await go(op, `${STORE}/`);
      await op.waitForSelector(`a[aria-label="Start Free: ${freeCard.title}"]`, { timeout: 30000 });
      await op.click(`a[aria-label="Start Free: ${freeCard.title}"]`);
      await op.waitForFunction(() => location.pathname === "/store/checkout", { timeout: 30000 });
      await waitText(op, "Existing Account (Login)");
      await op.type('form[aria-label="Sign in"] input[type="email"]', OWNER);
      await op.type('form[aria-label="Sign in"] input[type="password"]', PASSWORD);
      await op.click('form[aria-label="Sign in"] button[type="submit"]');
      await waitText(op, "Organization / Workspace");
      await (await op.$("select")).select(BUYER);
      await waitText(op, "Activate Free Plan");
      const quote = await bodyText(op);
      check("the no-cost checkout: nothing to pay, Activate Free Plan", /Activate Free Plan/.test(quote) && !/Pay ₹/.test(quote));
      await shot(op, "start-free-checkout-1440");
      await op.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Activate Free Plan").click());
      await op.waitForFunction(() => location.pathname === "/store/checkout/complete", { timeout: 60000 });
      await waitText(op, "Purchased product", 60000);
      // The server's own action for the product, read afresh after the order.
      await op.waitForFunction(
        (title) => [...document.querySelectorAll("button, a")].some((b) => [`Sign in to ${title}`, "Setting Up Your Product…"].includes(b.getAttribute("aria-label") || b.textContent.trim())) || /connecting this product/.test(document.body.innerText),
        { timeout: 60000 },
        freeCard.title,
      );
      const after = await bodyText(op);
      check("confirmation: Active, and the product's own next step (Sign in / Setting Up / connecting) - no Buy", /Active/.test(after) && !/Buy Now|Start Free/.test(after), after.match(/Sign in to [^\n]+|Setting Up[^\n]*|connecting[^\n]*/)?.[0] ?? "");
      await shot(op, "start-free-complete-1440");
      const orders = await api(op, "GET", `/api/v1/orgs/${BUYER}/orders`);
      const mine = (orders.json?.results ?? []).filter((o) => (o.product_codes ?? []).includes(freeCard.code));
      check("exactly one order, fulfilled, nothing charged", mine.length === 1 && mine[0].status === "fulfilled" && !mine[0].requires_payment, JSON.stringify(mine.map((o) => [o.status, o.requires_payment])));
      const access = await api(op, "GET", `/api/v1/orgs/${BUYER}/product-access`);
      const a = access.json?.products?.[freeCard.code];
      check("the server's access for it is no longer Start Free", a && a.action !== "start_free" && a.holding === "subscription", JSON.stringify(a));

      // Back on the home, the card shows the same answer.
      await go(op, `${STORE}/`);
      await op.waitForSelector(`#products a[aria-label="View details: ${freeCard.title}"]`, { timeout: 30000 });
      await new Promise((r) => setTimeout(r, 1500));
      const cardText = await op.$$eval("#products > div > ul > li", (els, t) => els.find((li) => li.querySelector("h3")?.textContent.trim() === t)?.innerText ?? "", freeCard.title);
      check("home card after activation: no Start Free / Buy Now", !/Start Free|Buy Now/.test(cardText), cardText.replace(/\s+/g, " "));
      if (a?.action === "open") {
        // Sign In asks the launch endpoint, then leaves for the product's own sign-in.
        await op.setRequestInterception(true);
        let leftFor = null;
        // Compare parsed origins: a prefix test would also match a host such as
        // "store.workeasy360.com.example".
        const storeOrigin = new URL(STORE).origin;
        op.on("request", (req) => {
          if (req.isNavigationRequest() && new URL(req.url()).origin !== storeOrigin) {
            leftFor = req.url();
            req.abort().catch(() => {});
          } else req.continue().catch(() => {});
        });
        await op.click(`#products button[aria-label="Sign in to ${freeCard.title}"]`);
        await op.waitForFunction(() => false, { timeout: 5000 }).catch(() => {});
        check("Sign In leaves for the product through the launch endpoint (WorkEasy360 SSO)", Boolean(leftFor), leftFor ?? "");
        await op.setRequestInterception(false);
      } else {
        check("Sign In is not offered before the product can be opened", !/Sign In/.test(cardText), `access ${a?.action}/${a?.reason}`);
      }
      await shot(op, "home-signed-in-1440");
      await owner.close();
    }

    // ================================================================ C. Super Admin
    const staff = await browser.createBrowserContext();
    const sp = await staff.newPage();
    watch(sp);
    await go(sp, `${ADMIN}/login`);
    await api(sp, "GET", "/api/v1/auth/session");
    const login = await api(sp, "POST", "/api/v1/auth/login", { email: STAFF, password: PASSWORD });
    check("Super Admin signs in on the admin host", login.status === 200, `${login.status} ${JSON.stringify(login.json).slice(0, 200)}`);
    const list = await api(sp, "GET", "/api/v1/admin/catalog/products");
    const target = (list.json?.results ?? []).find((p) => p.code === (available[0]?.code ?? ""));
    if (target) {
      const patched = await api(sp, "PATCH", `/api/v1/admin/catalog/products/${target.id}`, { accent: "purple", best_for_teams: true, featured: true });
      check("Super Admin sets the accent, Best for Teams and Featured", patched.status === 200, patched.status);
      await go(page, `${STORE}/`);
      await page.waitForSelector('#products a[aria-label^="View details: "]', { timeout: 30000 });
      const views = await page.$$eval('#products [role="group"][aria-label="Show"] button', (els) => els.map((e) => e.textContent.trim()));
      check("the Store now offers Featured and Best for Teams (and starts on Featured)", views.includes("Featured") && views.includes("Best for Teams"), views.join(","));
      const featured = await page.$$eval("#products > div > ul > li h3", (els) => els.map((e) => e.textContent.trim()));
      check("Featured shows the flagged product", featured.length === 1 && featured[0] === available[0].title, featured.join(","));
      const tint = await page.$eval("#products > div > ul > li", (li) => getComputedStyle(li).borderTopColor);
      check("its card wears the chosen accent (purple top edge)", tint === "rgb(124, 58, 237)", tint);
    }
    const code = `redesign_${Date.now().toString(36).slice(-5)}`;
    const made = await api(sp, "POST", "/api/v1/admin/catalog/products", { code, name: "Redesign Check Learning", description: "Courses and training." }, { "Idempotency-Key": `${code}-create` });
    check("Super Admin adds a product", made.status === 201 || made.status === 200, `${made.status} ${JSON.stringify(made.json).slice(0, 200)}`);
    const newId = made.json?.id;
    if (newId) {
      const listed = await api(sp, "PATCH", `/api/v1/admin/catalog/products/${newId}`, {
        category: "Learning Check",
        tagline: "Courses and training for teams.",
        store_summary: "Run courses, track learning and certify your team.",
        listing: "coming_soon",
      });
      check("...gives it a category and announces it (Coming Soon)", listed.status === 200, `${listed.status} ${JSON.stringify(listed.json).slice(0, 200)}`);
      await go(page, `${STORE}/`);
      await page.waitForSelector('#products a[aria-label^="View details: "]', { timeout: 30000 });
      const pills2 = await page.$$eval('nav[aria-label="Product categories"] button', (els) => els.map((e) => e.textContent.trim()));
      check("its new category appears on the Store with no frontend change", pills2.includes("Learning Check"), pills2.join(","));
      await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Product categories"] button')].find((b) => b.textContent.trim() === "Learning Check").click());
      await new Promise((r) => setTimeout(r, 300));
      const shown = await page.$$eval("#products > div > ul > li", (els) => els.map((li) => li.innerText.replace(/\s+/g, " ")));
      check("...with its card, Coming Soon and nothing to buy", shown.length === 1 && /Redesign Check Learning/.test(shown[0]) && /Coming Soon/.test(shown[0]) && !/Buy Now|Start Free|Try Free/.test(shown[0]), shown.join(" | "));
      await shot(page, "home-new-product-1440", false);
      const hidden = await api(sp, "PATCH", `/api/v1/admin/catalog/products/${newId}`, { listing: "hidden" });
      check("Super Admin unlists it", hidden.status === 200, hidden.status);
      await go(page, `${STORE}/`);
      await page.waitForSelector('#products a[aria-label^="View details: "]', { timeout: 30000 });
      const gone = !(await bodyText(page)).includes("Redesign Check Learning");
      const pills3 = await page.$$eval('nav[aria-label="Product categories"] button', (els) => els.map((e) => e.textContent.trim()));
      check("an unlisted product and its now-empty category leave the Store", gone && !pills3.includes("Learning Check"), pills3.join(","));
    }
    await staff.close();

    check("no CSP violation on any page", report.csp.length === 0, report.csp.slice(0, 3).join(" | "));
    check("no console error on any page", report.consoleErrors.length === 0, report.consoleErrors.slice(0, 3).join(" | "));
    check("no 5xx from the API", report.apiErrors.length === 0, report.apiErrors.slice(0, 3).join(" | "));
  } catch (err) {
    check("the journey ran to the end", false, err && err.stack ? err.stack : String(err));
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(OUT, "redesign-report.json"), JSON.stringify(report, null, 2));
    const failed = report.checks.filter((c) => !c.ok).length;
    console.log(`\n${report.checks.length - failed}/${report.checks.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
})();
