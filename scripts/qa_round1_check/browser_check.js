// Real-browser check: QA round 1 (2026-12-04). What a browser on the real host layout
// shows about the fixes for BUG-001..009 and OBS-01, against a real backend on the
// scratch database of scripts/store_domain_check plus scripts/qa_round1_check/qa_seed.py.
// Read-only: it signs in, opens pages and reads API answers; it never buys or changes.
//
// NODE_PATH=<scratch>/pptr/node_modules CHECK_PASSWORD=<seed's> IDS='<the SEED json>'
//   QA='<the QA json>' EDGE=127.0.0.1:8088 OUT=<dir> node scripts/qa_round1_check/browser_check.js

const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

const PASSWORD = process.env.CHECK_PASSWORD;
const IDS = JSON.parse(process.env.IDS);
const QA = JSON.parse(process.env.QA || "{}");
const EDGE = process.env.EDGE || "127.0.0.1:8088";
const OUT = process.env.OUT || ".";
const HOSTS = ["admin", "partner", "app", "auth", "api", "store"].map((p) => `${p}.workeasy360.com`);
const APP = "http://app.workeasy360.com";
const STORE = "http://store.workeasy360.com";
const ADMIN = "http://admin.workeasy360.com";
const AUTH = "http://auth.workeasy360.com";
const OWNER = "manoj@uap-acme.dev";
const STAFF = "staff@eco.test";
const SLUG = IDS.slug;

const report = { checks: [], skipped: [], consoleErrors: [], apiErrors: [], requests: {} };
function skip(name, why) {
  report.skipped.push({ name, why });
  console.log(`SKIP ${name} - ${why}`);
}
function check(name, ok, detail = "") {
  report.checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 600) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${String(detail).slice(0, 300)}` : ""}`);
}

function watch(page) {
  page.on("console", (msg) => {
    const t = msg.text();
    if (msg.type() === "error" && !/Failed to load resource: the server responded with a status of (401|403|404|409)/.test(t))
      report.consoleErrors.push(`${page.url()} ${t}`);
  });
  page.on("response", (res) => {
    if (res.url().includes("/api/") && res.status() >= 500) report.apiErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`);
  });
}

const settle = (page) => page.waitForNetworkIdle({ idleTime: 700, timeout: 25000 }).catch(() => {});
async function go(page, url) {
  const res = await page.goto(url, { waitUntil: "domcontentloaded" });
  await settle(page);
  return res;
}
const waitText = (page, needle, timeout = 30000) =>
  page.waitForFunction((t) => document.body && document.body.innerText.includes(t), { timeout }, needle);
const bodyText = (page) => page.evaluate(() => document.body.innerText);

async function api(page, url) {
  return page.evaluate(async (u) => {
    const res = await fetch(u, { credentials: "include" });
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON */
    }
    return { status: res.status, json };
  }, url);
}

async function signIn(page, base, email) {
  await go(page, `${base}/login`);
  await page.waitForSelector('input[type="email"]', { visible: true, timeout: 60000 });
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  await Promise.all([page.waitForFunction(() => !location.pathname.startsWith("/login"), { timeout: 90000 }), page.click('button[type="submit"]')]);
  await settle(page);
}

// A person's initials as a page shows them: an avatar's text or its data-initials.
async function avatarOf(page) {
  return page.evaluate(() => {
    const tagged = document.querySelector("[data-initials]");
    if (tagged) return tagged.getAttribute("data-initials");
    const one = /^[\p{Lu}\p{N}?]{1,2}$/u;
    const found = [...document.querySelectorAll("header *, nav *, [class*='avatar' i], [class*='account' i] *")].find(
      (e) => e.childElementCount === 0 && one.test(e.textContent.trim()),
    );
    return found ? found.textContent.trim() : "";
  });
}

// The platform's initials rule (frontend/src/lib/initials.ts), for the expected value.
function initials(name, email) {
  const words = (t, sep) =>
    t
      .trim()
      .split(sep)
      .map((w) => w.replace(/^[^\p{L}\p{N}]+/u, ""))
      .filter((w) => /[\p{L}\p{N}]/u.test(w));
  const fromName = words(name || "", /\s+/);
  const parts = fromName.length ? fromName : words((email || "").split("@")[0], /[\s._+-]+/);
  if (!parts.length) return "?";
  if (parts.length === 1) return Array.from(parts[0]).slice(0, 2).join("").toUpperCase();
  return (Array.from(parts[0])[0] + Array.from(parts[parts.length - 1])[0]).toUpperCase();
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
  const shot = (page, name, fullPage = false) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage }).catch(() => {});
  try {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    watch(page);
    await signIn(page, APP, OWNER);
    const session = await api(page, "/api/v1/auth/session");
    const user = session.json?.user ?? session.json ?? {};
    const displayName = user.display_name || user.name || user.full_name || "";
    const expectInitials = initials(displayName, OWNER);

    // ---------------------------------------------------------------- dashboard
    // BUG-007: count every API GET the dashboard's first load sends, from a fresh tab.
    const dash = await ctx.newPage();
    watch(dash);
    const gets = [];
    dash.on("request", (req) => {
      if (req.method() === "GET" && req.url().includes("/api/")) gets.push(req.url());
    });
    await go(dash, `${APP}/o/${SLUG}/dashboard`);
    await waitText(dash, "Renewals Due");
    await settle(dash);
    const counts = {};
    for (const u of gets) counts[u] = (counts[u] || 0) + 1;
    const dupes = Object.entries(counts).filter(([, n]) => n > 1);
    report.requests.dashboard = counts;
    const notifications = Object.entries(counts).filter(([u]) => /\/notifications(\?|$)/.test(u));
    check(
      "BUG-007: the dashboard's first load asks for notifications once",
      notifications.length > 0 && notifications.every(([, n]) => n === 1),
      JSON.stringify(notifications),
    );
    check("BUG-007: no API GET is sent twice on the dashboard's first load", dupes.length === 0, `${gets.length} GETs; dupes ${JSON.stringify(dupes)}`);

    const dashText = await bodyText(dash);
    const wallets = await api(dash, `/api/v1/orgs/${SLUG}/wallets`);
    const ai = wallets.json?.ai_credits ?? {};
    check(
      "BUG-004: the wallets API reports the allowance left, in AI tokens, apart from credits",
      ai.allowance_unit === "ai_tokens" && ai.credit_unit === "credits" && typeof ai.remaining_allowance === "number",
      JSON.stringify({ balance: ai.balance, included: ai.included_per_month, used: ai.used_this_month, left: ai.remaining_allowance }),
    );
    const leftText = `${Number(ai.remaining_allowance ?? 0).toLocaleString("en-IN")} AI tokens left · ${Number(ai.balance ?? 0).toLocaleString("en-IN")} credits`;
    check("BUG-004: the dashboard's AI tile shows the allowance left beside the credits", dashText.replace(/\s+/g, " ").includes(leftText), leftText);
    // The three wallet rows stay inside their card (2026-12-04: a long AI line pushed them out).
    const spill = await dash.evaluate(() => {
      const list = [...document.querySelectorAll("ul")].find((u) => u.innerText.includes("Platform Wallet") && u.innerText.includes("Consumption Wallet"));
      const card = list && list.closest("section");
      if (!list || !card) return null;
      const edge = card.getBoundingClientRect().right;
      return Math.max(...[...list.querySelectorAll("a")].map((a) => a.getBoundingClientRect().right - edge));
    });
    check("the dashboard's wallet rows stay inside their card", spill !== null && spill <= 0, `overhang ${spill}px`);

    const dashApi = await api(dash, `/api/v1/orgs/${SLUG}/dashboard?window=30`);
    const subsApi = await api(dash, `/api/v1/orgs/${SLUG}/subscriptions`);
    const subsList = Array.isArray(subsApi.json) ? subsApi.json : (subsApi.json?.results ?? subsApi.json?.subscriptions ?? []);
    const live = subsList.filter((s) => !["expired", "cancelled"].includes(s.status));
    check(
      "OBS-01: the dashboard API lists every live subscription, with counts",
      Array.isArray(dashApi.json?.subscriptions) && dashApi.json.subscriptions.length === live.length && dashApi.json.subscription_counts?.total === live.length,
      JSON.stringify({ listed: dashApi.json?.subscriptions?.length, counts: dashApi.json?.subscription_counts, live: live.length }),
    );
    check(
      "OBS-01: the single `subscription` field is kept (backward compatible), now with its id",
      live.length === 0 ? dashApi.json?.subscription == null : Boolean(dashApi.json?.subscription?.id),
      JSON.stringify(dashApi.json?.subscription ?? null).slice(0, 200),
    );
    for (const w of ["100000", "0", "-5", "abc"]) {
      const r = await api(dash, `/api/v1/orgs/${SLUG}/dashboard?window=${w}`);
      check(`Window check: dashboard?window=${w} answers without a server error`, r.status < 500, `${r.status} ${JSON.stringify(r.json?.window ?? r.json?.detail ?? "").slice(0, 120)}`);
    }

    // BUG-005: the Renewals Due figure counts the same calendar days the list shows.
    const renewalsStat = await dash.evaluate(() => {
      const label = [...document.querySelectorAll("*")].find((e) => e.childElementCount === 0 && e.textContent.trim() === "Renewals Due");
      let card = label;
      for (let i = 0; i < 5 && card && !/\d/.test(card.innerText.replace("Renewals Due", "")); i++) card = card.parentElement;
      return card ? card.innerText : "";
    });
    const now = Date.now();
    const dayOf = (t) => {
      const d = new Date(t);
      return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    };
    const expected = live
      .filter((s) => !s.cancel_at)
      .flatMap((s) => {
        const ends = s.status === "trialing" && s.trial_ends_at ? s.trial_ends_at : s.current_period_end;
        if (!ends) return [];
        const days = Math.round((dayOf(Date.parse(ends)) - dayOf(now)) / 86400000);
        const keep = days >= 0 && days <= 30 && Date.parse(ends) >= now;
        return keep ? s.items.filter((i) => !i.removed_at && i.product_code) : [];
      }).length;
    const shown = Number((renewalsStat.match(/Renewals Due\s*\n?\s*(\d+)/) || renewalsStat.match(/(\d+)/) || [])[1]);
    check("BUG-005: Renewals Due = the lines renewing within 30 calendar days", shown === expected, `shown ${shown}, expected ${expected} (${renewalsStat.replace(/\s+/g, " ")})`);
    check("BUG-008: the dashboard's tab title ends in WorkEasy360", /WorkEasy360$/.test(await dash.title()), await dash.title());
    const appAvatar = await avatarOf(dash);
    check("BUG-009: app.workeasy360.com's avatar follows the one rule", appAvatar === expectInitials, `${appAvatar} vs ${expectInitials} (${displayName || OWNER})`);
    await shot(dash, "dashboard-1440");
    await dash.setViewport({ width: 390, height: 844 });
    await settle(dash);
    await shot(dash, "dashboard-390", true);
    await dash.close();

    // ---------------------------------------------------------------- AI credits page
    await go(page, `${APP}/o/${SLUG}/wallets/ai-credits`);
    await waitText(page, "Allowance left this month");
    const aiPage = await bodyText(page);
    check(
      "BUG-004: the AI Credits page shows 'Allowance left this month' and the credit balance apart",
      aiPage.includes("Allowance left this month") && aiPage.includes("Credit balance"),
      "",
    );
    await shot(page, "ai-credits-1440");

    // ---------------------------------------------------------------- Store (console)
    await go(page, `${APP}/o/${SLUG}/store?sort=price_asc`);
    await page.waitForFunction(() => document.title.startsWith("Store"), { timeout: 30000 }).catch(() => {});
    check("BUG-008: the console Store's tab title is 'Store · WorkEasy360'", (await page.title()) === "Store · WorkEasy360", await page.title());
    const storeApi = await api(page, `/api/v1/orgs/${SLUG}/store?sort=price_asc`);
    const cards = (storeApi.json?.products ?? storeApi.json?.items ?? storeApi.json?.results ?? []).filter((c) => c.price);
    const perMonth = cards.map((c) => [c.code ?? c.product_code, c.price.amount_minor, c.price.interval, c.price.per_month_minor]);
    const sorted = perMonth.every((row, i) => i === 0 || (perMonth[i - 1][3] ?? 0) <= (row[3] ?? 0));
    check("BUG-006: price low-to-high is ordered by the price per month", cards.length > 1 && sorted, JSON.stringify(perMonth));
    const sortLabels = storeApi.json?.sorts ? JSON.stringify(storeApi.json.sorts) : await bodyText(page);
    check("BUG-006: the sort says 'Price per month'", /Price per month: low to high/.test(sortLabels), "");
    await shot(page, "store-console-price-asc");
    const productPage = await api(page, `/api/v1/orgs/${SLUG}/store/easybook`);

    // ---------------------------------------------------------------- Store host
    const storeTab = await ctx.newPage();
    watch(storeTab);
    await signIn(storeTab, STORE, OWNER);
    await go(storeTab, `${STORE}/store/products?sort=price_asc`);
    await shot(storeTab, "store-products-price-asc");
    const storeAvatar = await avatarOf(storeTab);
    check("BUG-009: the Store host's avatar follows the same rule", storeAvatar === expectInitials, `${storeAvatar || "(no avatar shown)"} vs ${expectInitials}`);
    await storeTab.close();
    const pageFeatures = (productPage.json?.product?.feature_cards ?? productPage.json?.feature_cards ?? []).map((f) => f.title ?? f);
    const card = cards.find((c) => (c.code ?? c.product_code) === "easybook") ?? {};
    const lines = card.card_highlights ?? card.highlights ?? [];
    const fromPage = pageFeatures.length ? pageFeatures.slice(0, 3) : (productPage.json?.product?.highlights ?? []).slice(0, 3);
    check("BUG-003: a card lists what its product page lists", JSON.stringify(lines) === JSON.stringify(fromPage), `${JSON.stringify(lines)} vs ${JSON.stringify(fromPage)}`);

    // ---------------------------------------------------------------- titles
    await go(page, `${APP}/o/${SLUG}/store/easybook`);
    await page.waitForFunction(() => !document.title.startsWith("Store") && document.title !== "WorkEasy360", { timeout: 20000 }).catch(() => {});
    check("BUG-008: a product page in the console is titled after the product", /Books|EasyBook/i.test(await page.title()), await page.title());
    await go(page, `${APP}/this-page-does-not-exist`);
    await page.waitForFunction(() => document.title.startsWith("Page not found"), { timeout: 15000 }).catch(() => {});
    check("BUG-008: the 404 page is titled 'Page not found · WorkEasy360'", (await page.title()) === "Page not found · WorkEasy360", await page.title());

    // ---------------------------------------------------------------- Accounts
    const accountsTab = await ctx.newPage();
    watch(accountsTab);
    // Accounts shares the session: its sign-in page sends a signed-in person on.
    await go(accountsTab, `${AUTH}/account`);
    if (!accountsTab.url().startsWith(`${AUTH}/account`)) {
      // Accounts serves its own pages only while it hosts identity (W360_ACCOUNTS_IDENTITY,
      // with the backend's Accounts settings); this stack runs without it.
      skip("BUG-009: Accounts shows the same initials", `Accounts identity is off on this stack: ${accountsTab.url()}`);
    } else {
      const accountsAvatar = await avatarOf(accountsTab);
      check("BUG-009: Accounts shows the same initials", accountsAvatar === expectInitials, `${accountsAvatar || "(no avatar shown)"} vs ${expectInitials}`);
      await shot(accountsTab, "accounts-1440");
    }
    await accountsTab.close();

    // ---------------------------------------------------------------- Super Admin
    const staffCtx = await browser.createBrowserContext();
    const staff = await staffCtx.newPage();
    watch(staff);
    await signIn(staff, ADMIN, STAFF);
    const detail = await api(staff, `/api/v1/admin/products/${QA.easybook_id}`);
    const warnings = detail.json?.product?.warnings ?? [];
    check(
      "BUG-001/002: the product page's API warns about the 'Trial Plan' sold as an ordinary plan",
      warnings.some((w) => w.key === "trial_named_free_plan" && w.plan_code === "easybook_trial_plan"),
      JSON.stringify(warnings),
    );
    const blocking = (detail.json?.product?.readiness ?? []).some((r) => r.key === "trial_named_free_plan");
    check("BUG-001/002: the warning never blocks publishing", !blocking, "");
    await go(staff, `${ADMIN}/admin/products/${QA.easybook_id}`);
    await waitText(staff, "Plans worth a second look").catch(() => {});
    const adminText = await bodyText(staff);
    check("BUG-001/002: the Super Admin sees the warning on the product page", /Plans worth a second look/.test(adminText) && /Trial Plan/.test(adminText), "");
    const gap = await staff.evaluate(() => {
      const h = [...document.querySelectorAll("h2, h3")].find((e) => e.textContent.trim() === "Overview");
      const dt = h && h.closest("section")?.querySelector("dt");
      return h && dt ? Math.round(dt.getBoundingClientRect().top - h.getBoundingClientRect().bottom) : null;
    });
    check("the product Overview's fields start right under its heading", gap !== null && gap < 64, `${gap}px`);
    await shot(staff, "admin-product-warning", true);
  } catch (err) {
    check("the run finished", false, String(err && err.stack ? err.stack : err));
  } finally {
    check("no console errors", report.consoleErrors.length === 0, report.consoleErrors.slice(0, 5).join(" | "));
    check("no API 5xx", report.apiErrors.length === 0, report.apiErrors.slice(0, 5).join(" | "));
    fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
    const failed = report.checks.filter((c) => !c.ok).length;
    console.log(`\n${report.checks.length - failed} passed, ${failed} failed, ${report.skipped.length} skipped`);
    await browser.close();
    process.exitCode = failed ? 1 : 0;
  }
})();
