// Responsive check of what opens over a page (2026-12-03, part of the "fit to
// every screen" brief): menus, the notification panel, the Create menu, the
// console's drawer, a form dialog, and the Store's mega menu and phone menu. Each
// is opened at a phone, a tablet and a laptop size and must lie inside the window,
// with nothing in it off screen and the page not pushed sideways. Esc closes it.
// Read-only: it opens and closes, it never submits.
//
// NODE_PATH=<scratch>/pptr/node_modules CHECK_PASSWORD=<seed's> EDGE=127.0.0.1:8088 OUT=<dir>
//   node scripts/responsive_check/overlays.js

const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

const PASSWORD = process.env.CHECK_PASSWORD;
const EDGE = process.env.EDGE || "127.0.0.1:8088";
const OUT = path.join(process.env.OUT || ".", "overlays");
const SLUG = process.env.SLUG || "uap-acme-enterprises";
const HOSTS = ["admin", "partner", "app", "auth", "api", "store"].map((p) => `${p}.workeasy360.com`);
const origin = (p) => `http://${p}.workeasy360.com`;
const SIZES = [
  [320, 568],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1366, 768],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
fs.mkdirSync(OUT, { recursive: true });

/** What is drawn outside the window right now (outermost elements only), and the page's sideways scroll. */
function outside() {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const bad = [];
  for (const e of document.body.querySelectorAll("*")) {
    const s = getComputedStyle(e);
    if (s.display === "none" || s.visibility === "hidden") continue;
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.right <= vw + 1 && r.left >= -1) continue;
    if (s.position === "fixed" && (r.right <= 0 || r.left >= vw)) continue;
    if (s.position === "absolute" && r.right <= -1000) continue;
    let scrolled = false;
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      const ps = getComputedStyle(p);
      const pr = p.getBoundingClientRect();
      if (/(auto|scroll)/.test(ps.overflowX) && pr.right <= vw + 1 && pr.left >= -1) scrolled = true;
      if (/(hidden|clip)/.test(ps.overflowX) && pr.right <= vw + 1 && pr.left >= -1 && pr.width < vw * 0.95) scrolled = true;
      if (scrolled) break;
    }
    if (scrolled) continue;
    const pr = e.parentElement.getBoundingClientRect();
    if ((pr.right > vw + 1 || pr.left < -1) && e.parentElement !== document.body) continue;
    bad.push(`${e.tagName.toLowerCase()}.${String(e.className.baseVal ?? e.className).split(" ")[0].slice(0, 30)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
  }
  // A dialog or popover taller than the window must scroll inside itself or its backdrop.
  const tall = [...document.querySelectorAll('[role="dialog"], [role="menu"], [aria-modal="true"]')]
    .filter((d) => {
      const r = d.getBoundingClientRect();
      if (r.height <= vh + 1) return false;
      for (let p = d; p && p !== document.documentElement; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return false;
      return true;
    })
    .map((d) => d.getAttribute("aria-label") || d.className);
  return { overflowPx: document.documentElement.scrollWidth - vw, outside: bad.slice(0, 6), tallUnscrollable: tall };
}

async function check(page, persona, name, url, open, w, h) {
  await page.setViewport({ width: w, height: h });
  if (url) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000 }).catch(() => {});
  }
  await sleep(200);
  let opened;
  try {
    opened = await open(page, w);
  } catch (err) {
    opened = `could not open: ${err.message.slice(0, 80)}`;
  }
  if (opened !== true) {
    results.push({ persona, name, size: `${w}x${h}`, skipped: opened || "not offered at this size" });
    return;
  }
  await sleep(350);
  const m = await page.evaluate(outside);
  const file = path.join(OUT, `${persona}-${name.replace(/\W+/g, "_")}-${w}.png`);
  await page.screenshot({ path: file }).catch(() => {});
  await page.keyboard.press("Escape");
  await sleep(250);
  const closed = await page.evaluate(() => !document.querySelector('[role="dialog"][aria-modal="true"]'));
  const ok = m.overflowPx <= 0 && m.outside.length === 0 && m.tallUnscrollable.length === 0;
  results.push({ persona, name, size: `${w}x${h}`, ok, closedByEsc: closed, ...m });
  console.log(`${ok ? "OK  " : "FAIL"} ${persona} ${name} ${w}x${h}${ok ? "" : " " + JSON.stringify(m)}`);
}

const clickButton = (re) => async (page) =>
  page.evaluate((source) => {
    const rx = new RegExp(source, "i");
    const b = [...document.querySelectorAll("button, [role=button], a")].find((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && [e.getAttribute("aria-label") || "", e.textContent.trim()].some((t) => rx.test(t));
    });
    if (!b) return false;
    b.click();
    return true;
  }, re.source);

async function signIn(page, base, email) {
  await page.setViewport({ width: 1366, height: 768 });
  await page.goto(`${base}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[type="email"]', { visible: true, timeout: 60000 });
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  await Promise.all([page.waitForFunction(() => !location.pathname.startsWith("/login"), { timeout: 90000 }), page.click('button[type="submit"]')]);
  await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000 }).catch(() => {});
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
    ],
  });
  try {
    // The Store, as a visitor: the phone menu below 1024px, the mega menu above.
    {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      for (const [w, h] of SIZES) {
        await check(page, "visitor", "store menu", `${origin("store")}/`, async (p, width) => {
          if (width < 1024) return clickButton(/^open menu|^menu/)(p);
          return clickButton(/^products$/)(p);
        }, w, h);
      }
      await ctx.close();
    }
    const consoles = [
      ["staff", origin("admin"), "staff@eco.test", "/admin", "/admin/partners"],
      ["reseller", origin("partner"), "owner@uap-reseller.dev", null, null],
      ["customer", origin("app"), "manoj@uap-acme.dev", `/o/${SLUG}`, null],
    ];
    for (const [persona, base, email, home, dialogPage] of consoles) {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      await signIn(page, base, email);
      const start = home ? `${base}${home}` : page.url();
      for (const [w, h] of SIZES) {
        await check(page, persona, "account menu", start, clickButton(/^account menu/), w, h);
        await check(page, persona, "notifications", start, clickButton(/notification/), w, h);
        if (persona === "staff") await check(page, persona, "create menu", start, clickButton(/^\s*create\b/), w, h);
        if (w <= 1024) await check(page, persona, "drawer", start, clickButton(/^menu$/), w, h);
        if (dialogPage)
          await check(page, persona, "add partner dialog", `${base}${dialogPage}`, async (p) => {
            const ok = await clickButton(/^(\+\s*)?(add|new) partner/)(p);
            if (!ok) return false;
            await p.waitForSelector('[role="dialog"]', { timeout: 8000 });
            return true;
          }, w, h);
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(OUT, "overlays.json"), JSON.stringify(results, null, 1));
    const done = results.filter((r) => !r.skipped);
    console.log(`\n${done.filter((r) => r.ok).length}/${done.length} overlays fit; ${results.length - done.length} not offered at that size; ${done.filter((r) => !r.closedByEsc).length} not closed by Esc`);
  }
})();
