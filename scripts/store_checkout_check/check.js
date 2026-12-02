// Real-browser check for ADR-080 (the owner's "Complete Store, Checkout &
// Subscription System Upgrade", 2026-12-02), on the store_domain_check seed:
//
//   A. the public Store: the card's "from" price at its real period (never
//      ₹0/month); the product page at seven widths (no sideways scroll, one h1,
//      axe at 1440 and 390), every plan option and the trial, Compare plans, no
//      separate Screenshots section;
//   B. a free trial from the product page: trial checkout (no payment fields),
//      sign in, start, confirmation;
//   C. upgrading during the trial: the checkout says the trial keeps running,
//      asks for consent, pays (Platform Wallet + test provider), confirms a
//      scheduled plan; product access reports it; no second subscription line;
//   D. the User Admin Store: the same card and the same product page inside
//      User Admin, its links staying there.
//
// NODE_PATH=<scratch>/pptr/node_modules AXE_PATH=<axe.min.js> CHECK_PASSWORD=<seed's>
//   IDS='<the SEED json>' EDGE=127.0.0.1:8088 OUT=<dir> node scripts/store_checkout_check/check.js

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
const APP = "http://app.workeasy360.com";
const OWNER = "manoj@uap-acme.dev";
const BUYER = IDS.beta;
const WIDTHS = [1920, 1440, 1366, 1024, 768, 390, 360];

const report = { checks: [], csp: [], consoleErrors: [], apiErrors: [], pages: [] };
function check(name, ok, detail = "") {
  report.checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 500) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${String(detail).slice(0, 240)}` : ""}`);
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
const waitMatch = (page, source, timeout = 30000) =>
  page.waitForFunction((s) => document.body && new RegExp(s).test(document.body.innerText), { timeout }, source);
async function axe(page) {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return r.violations.map((v) => `${v.id}: ${v.nodes.length} (${v.nodes[0]?.target?.join(" ")})`);
  });
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const h1s = (page) => page.$$eval("h1", (els) => els.map((e) => e.textContent.trim()));
const bodyText = (page) => page.evaluate(() => document.body.innerText);

/** Click the first enabled button or link whose text (spaces collapsed) matches. */
async function clickMatch(page, source, selector = "button, a") {
  const handle = await page.waitForFunction(
    (s, sel) => [...document.querySelectorAll(sel)].find((b) => new RegExp(s).test(b.textContent.trim().replace(/\s+/g, " ")) && !b.disabled),
    { timeout: 30000 },
    source,
    selector,
  );
  await handle.asElement().click();
}

async function api(page, method, url, body) {
  return page.evaluate(
    async (m, u, b) => {
      const csrf = document.cookie.split("; ").find((c) => c.startsWith("w360_csrf="))?.split("=")[1] ?? "";
      const res = await fetch(u, {
        method: m,
        headers: { "content-type": "application/json", "X-CSRFToken": csrf },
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
  );
}

/** The page at every width: no sideways scroll, a full-page screenshot each; one
 * h1 and axe clean at 1440 and 390. */
async function widths(page, name, shot) {
  const result = {};
  for (const w of WIDTHS) {
    await page.setViewport({ width: w, height: w < 600 ? 800 : 900 });
    await new Promise((r) => setTimeout(r, 400));
    result[w] = await overflow(page);
    await shot(page, `${name}-${w}`);
  }
  await page.setViewport({ width: 1440, height: 900 });
  await new Promise((r) => setTimeout(r, 300));
  const headings = await h1s(page);
  const wide = await axe(page);
  await page.setViewport({ width: 390, height: 800 });
  await new Promise((r) => setTimeout(r, 300));
  const narrow = await axe(page);
  await page.setViewport({ width: 1440, height: 900 });
  report.pages.push({ name, url: page.url(), h1: headings, axe: [...wide, ...narrow], overflow: result });
  check(`${name}: no sideways scroll at ${WIDTHS.join(", ")} px`, Object.values(result).every((v) => v <= 0), JSON.stringify(result));
  check(`${name}: exactly one h1`, headings.length === 1, headings.join(" | "));
  check(`${name}: axe WCAG 2.1 A/AA clean at 1440 and 390`, wide.length === 0 && narrow.length === 0, [...wide, ...narrow].join("; "));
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
  let page = null;
  try {
    const ctx = await browser.createBrowserContext();
    page = await ctx.newPage();
    watch(page);

    // ------------------------------------------------------------ A. the public Store
    await go(page, `${STORE}/store/products`);
    await page.waitForSelector('a[aria-label="View details: WorkEasy Books"]', { timeout: 30000 });
    const cardText = await page.$eval('a[aria-label="View details: WorkEasy Books"]', (a) => a.closest("li").innerText);
    check("the card's from price is the paid plan at its real period", /₹24,000/.test(cardText) && /\/year/.test(cardText) && !/₹0/.test(cardText), cardText.replace(/\s+/g, " "));
    check("the card shows the trial on its own line", /free trial/i.test(cardText), cardText.replace(/\s+/g, " "));
    await widths(page, "store-products", shot);

    await go(page, `${STORE}/store/product/easybook`);
    await page.waitForSelector('aside[aria-label="Buy WorkEasy Books"]', { timeout: 30000 });
    const options = await page.$$eval('aside[aria-label="Buy WorkEasy Books"] input[type="radio"]', (els) =>
      els.map((e) => e.closest("label").querySelector("strong").textContent.trim()),
    );
    check("the panel offers the trial and every plan", options.some((o) => /Free trial/.test(o)) && options.some((o) => /Professional/.test(o)) && options.some((o) => /^Free/.test(o)), options.join(" | "));
    const productText = await bodyText(page);
    check("Compare plans is on the page; the separate Screenshots section is gone", /Compare plans/.test(productText) && !/\nScreenshots\n/.test(productText));
    check("no placeholder values on the page", !/\[CONFIRM\]/.test(productText));
    await widths(page, "product", shot);

    // ------------------------------------------------------------ B. the free trial
    await clickMatch(page, "^Free trial", "label");
    await clickMatch(page, "^Start free trial", "a");
    await page.waitForFunction(() => location.pathname === "/store/checkout" && location.search.includes("trial="), { timeout: 30000 });
    await waitText(page, "Start your free trial");
    const trialPage = await bodyText(page);
    check("the trial checkout asks for no payment or billing details", !/Payment method/.test(trialPage) && !/PIN code/.test(trialPage) && /₹0/.test(trialPage));
    await shot(page, "checkout-trial-signed-out-1440");
    await page.type('form[aria-label="Sign in"] input[type="email"]', OWNER);
    await page.type('form[aria-label="Sign in"] input[type="password"]', PASSWORD);
    await page.click('form[aria-label="Sign in"] button[type="submit"]');
    await waitText(page, "Organization name");
    const orgSelect = await page.waitForFunction(
      (b) => [...document.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.value === b)),
      { timeout: 30000 },
      BUYER,
    );
    await orgSelect.asElement().select(BUYER);
    await new Promise((r) => setTimeout(r, 800));
    await widths(page, "checkout-trial", shot);
    await clickMatch(page, "Start free trial$", "button");
    await page.waitForFunction(() => location.pathname === "/store/checkout/complete", { timeout: 60000 });
    await waitText(page, "Free trial activated", 60000);
    await shot(page, "complete-trial-1440");
    const accessAfterTrial = await api(page, "GET", `/api/v1/orgs/${BUYER}/product-access`);
    const trialFacts = accessAfterTrial.json?.products?.easybook ?? {};
    check("after the trial: Open, held as a trial, with its end date", trialFacts.holding === "trial" && Boolean(trialFacts.trial_ends_at), JSON.stringify(trialFacts).slice(0, 300));

    // ------------------------------------------------------------ C. upgrade during the trial
    await go(page, `${STORE}/store/product/easybook`);
    await page.waitForSelector('aside[aria-label="Buy WorkEasy Books"]', { timeout: 30000 });
    await waitMatch(page, "Trial Active|Free trial ·");
    await clickMatch(page, "^Professional", "label");
    await clickMatch(page, "^Upgrade - continue to checkout", "a");
    await page.waitForFunction(() => location.pathname === "/store/checkout" && location.search.includes("plan="), { timeout: 30000 });
    await waitText(page, "Your free trial keeps running", 60000);
    const upgrade = await bodyText(page);
    check("the checkout says the trial keeps running and when the plan starts", /active until/.test(upgrade) && /starts on/.test(upgrade));
    check("no \"You already own this product\"", !/already (own|has)/i.test(upgrade));
    await widths(page, "checkout-upgrade", shot);
    // Billing details first, if this organization has none saved yet.
    if (/Continue to payment/.test(await bodyText(page))) {
      await clickMatch(page, "Continue to payment", "button");
      await waitMatch(page, "Billing details saved|Choose the state", 30000);
      if (/Choose the state/.test(await bodyText(page))) {
        const state = await page.waitForFunction(() => [...document.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.value === "Delhi")));
        await state.asElement().select("Delhi");
        await clickMatch(page, "Continue to payment", "button");
        await waitText(page, "Billing details saved", 30000);
      }
    }
    await waitText(page, "GST (18%)", 30000);
    const consent = await page.waitForSelector('input[type="checkbox"]');
    const payDisabled = await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /^Pay/.test(b.textContent.trim().replace(/\s+/g, " ").replace(/^\W+/, "")))?.disabled ?? null);
    check("Pay waits for the customer's consent to the dates", payDisabled === true, String(payDisabled));
    await consent.click();
    await shot(page, "checkout-upgrade-consented-1440");
    await clickMatch(page, "Pay ₹", "button");
    await page.waitForFunction(() => location.pathname === "/billing/test-checkout", { timeout: 60000 });
    await clickMatch(page, "^Pay \\(succeed\\)$", "button");
    await waitText(page, "Test payment succeeded");
    await clickMatch(page, "^Return to the Store$", "a");
    await page.waitForFunction(() => location.pathname === "/store/checkout/complete", { timeout: 30000 });
    await waitText(page, "Purchase successful - your plan starts", 60000);
    await shot(page, "complete-upgrade-1440");
    const done = await bodyText(page);
    check("the confirmation names the plan, its start and its seats", /Scheduled - starts/.test(done) && /Seats included/.test(done), done.slice(0, 300));
    const facts = (await api(page, "GET", `/api/v1/orgs/${BUYER}/product-access`)).json?.products?.easybook ?? {};
    check("product access: still open on the trial, the paid plan scheduled", facts.action === "open" && facts.holding === "trial" && facts.scheduled?.plan_name === "Professional", JSON.stringify(facts).slice(0, 300));
    const subs = (await api(page, "GET", `/api/v1/orgs/${BUYER}/subscriptions`)).json?.results ?? [];
    const lines = subs.flatMap((s) => s.items ?? []).filter((i) => i.product_code === "easybook");
    check("no subscription line yet: nothing doubled, nothing cut short", lines.length === 0, JSON.stringify(lines).slice(0, 200));

    // ------------------------------------------------------------ D. the User Admin Store
    await go(page, `${STORE}/store`);
    await waitText(page, "My Account");
    await clickMatch(page, "^My Account$");
    await page.waitForFunction(() => location.host === "app.workeasy360.com" && !location.pathname.startsWith("/login"), { timeout: 60000 });
    await go(page, `${APP}/o/${BUYER}/store`);
    await page.waitForSelector('a[aria-label="View details: WorkEasy Books"]', { timeout: 30000 });
    const consoleCard = await page.$eval('a[aria-label="View details: WorkEasy Books"]', (a) => ({ href: a.getAttribute("href"), text: a.closest("li").innerText }));
    check("User Admin Store: the same card, its price at its real period", /₹24,000/.test(consoleCard.text) && /\/year/.test(consoleCard.text) && !/₹0/.test(consoleCard.text), consoleCard.text.replace(/\s+/g, " "));
    check("User Admin Store: links stay in User Admin", consoleCard.href === `/o/${BUYER}/store/easybook`, consoleCard.href);
    await widths(page, "admin-store", shot);
    await go(page, `${APP}/o/${BUYER}/store/easybook`);
    await page.waitForSelector('aside[aria-label="Buy WorkEasy Books"]', { timeout: 30000 });
    const consoleProduct = await bodyText(page);
    check("User Admin product page: the same page, the scheduled plan shown", /Compare plans/.test(consoleProduct) && /starts/.test(consoleProduct));
    await widths(page, "admin-product", shot);

    check("no CSP violation on any page", report.csp.length === 0, report.csp.slice(0, 3).join(" | "));
    check("no console error on any page", report.consoleErrors.length === 0, report.consoleErrors.slice(0, 3).join(" | "));
    check("no 5xx from the API", report.apiErrors.length === 0, report.apiErrors.slice(0, 3).join(" | "));
  } catch (err) {
    check("the journey ran to the end", false, err && err.stack ? err.stack : String(err));
    if (page) {
      await shot(page, "failure");
      const at = await page.evaluate(() => `${location.href}\n${document.body.innerText}`).catch(() => "");
      fs.writeFileSync(path.join(OUT, "failure.txt"), at);
    }
  } finally {
    fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
    const failed = report.checks.filter((c) => !c.ok).length;
    console.log(`\n${report.checks.length - failed}/${report.checks.length} checks passed`);
    await browser.close();
    process.exit(failed ? 1 : 0);
  }
})();
