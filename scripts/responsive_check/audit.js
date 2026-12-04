// Responsive audit (2026-12-03, the owner's "Universal Software Responsive &
// Fit-to-Screen" brief). Signs in as every kind of user on the scratch database of
// scripts/store_domain_check (Super Admin, a Reseller, an Affiliate, a White Label
// partner, a customer owner with a populated and an empty organization) plus a
// visitor, walks every page their menus, tabs and tables lead to, and resizes each
// page in place through the brief's screen sizes. Browser zoom is measured through
// the CSS widths it produces (a 1280 px window at 125 % lays out at 1024 px, at
// 150 % at 853 px, at 200 % at 640 px; 80 % at 1600 px), and the landscape phones
// through their rotated sizes. The consoles are measured again with the sidebar
// collapsed to its icon rail.
//
// For each page and size it records the faults the brief forbids: page-level
// sideways scrolling, content pushed off screen outside a scroll region, clipped
// text, touch targets under 24 px (44 px recommended on phones is reported apart),
// text under 12 px, and on wide screens how much of the screen the content uses.
// Screenshots at 390, 768, 1366 and 2560 px. Read-only: it signs in and opens
// pages, it never presses a button that changes anything.
//
// NODE_PATH=<scratch>/pptr/node_modules CHECK_PASSWORD=<seed's> SLUG=<org slug> BETA=<beta slug>
//   EDGE=127.0.0.1:8088 OUT=<dir> LABEL=before [BROWSER=chrome|edge|firefox] [ONLY=staff,visitor]
//   (firefox: run scripts/responsive_check/firefox-proxy.js <FIREFOX_PROXY port> <edge port> first)
//   [MAX_PAGES=80] node scripts/responsive_check/audit.js

const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

const PASSWORD = process.env.CHECK_PASSWORD;
const EDGE = process.env.EDGE || "127.0.0.1:8088";
const LABEL = process.env.LABEL || "run";
const OUT = path.join(process.env.OUT || ".", LABEL);
const SLUG = process.env.SLUG || "uap-acme-enterprises";
const BETA = process.env.BETA || "uap-beta-labs";
const MAX_PAGES = Number(process.env.MAX_PAGES || 80);
const ONLY = (process.env.ONLY || "").split(",").filter(Boolean);
const QUICK = process.env.QUICK === "1";
const BROWSERS = {
  chrome: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  edge: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
};
const BROWSER = process.env.BROWSER || "chrome";
const FIREFOX = "C:/Program Files/Mozilla Firefox/firefox.exe";
const FIREFOX_PROXY = Number(process.env.FIREFOX_PROXY || 8089);
const HOSTS = ["admin", "partner", "app", "auth", "api", "store"].map((p) => `${p}.workeasy360.com`);
const origin = (p) => `http://${p}.workeasy360.com`;

// [label, width, height]. The brief's devices, then zoom and landscape equivalents.
const SIZES = [
  ["320x568", 320, 568],
  ["375x667", 375, 667],
  ["390x844", 390, 844],
  ["zoom200-640", 640, 360],
  ["768x1024", 768, 1024],
  ["landscape-844x390", 844, 390],
  ["zoom150-853", 853, 480],
  ["1024x768", 1024, 768],
  ["1280x720", 1280, 720],
  ["1366x768", 1366, 768],
  ["1440x900", 1440, 900],
  ["1536x864", 1536, 864],
  ["zoom80-1600", 1600, 900],
  ["1920x1080", 1920, 1080],
  ["2560x1440", 2560, 1440],
  ["3840x2160", 3840, 2160],
];
const QUICK_SIZES = ["320x568", "390x844", "768x1024", "1024x768", "1366x768", "1920x1080", "2560x1440"];
const SHOTS = new Set(["390x844", "768x1024", "1366x768", "2560x1440"]);
const RAIL_SIZES = ["1024x768", "1280x720", "1366x768", "1920x1080"];

const PERSONAS = [
  {
    key: "visitor",
    start: [
      `${origin("store")}/`,
      `${origin("app")}/login`,
      `${origin("app")}/signup`,
      `${origin("app")}/forgot-password`,
      `${origin("admin")}/login`,
      `${origin("partner")}/login`,
      `${origin("auth")}/login`,
      `${origin("app")}/products`,
      `${origin("app")}/pricing`,
      `${origin("app")}/services`,
      `${origin("app")}/contact`,
    ],
    crawl: [origin("store")],
  },
  { key: "staff", email: "staff@eco.test", login: origin("admin"), crawl: [origin("admin")], rail: true },
  { key: "reseller", email: "owner@uap-reseller.dev", login: origin("partner"), crawl: [origin("partner")], rail: true },
  { key: "affiliate", email: "owner@uap-affiliate.dev", login: origin("partner"), crawl: [origin("partner")], rail: true },
  { key: "white-label", email: "owner@uap-brand.dev", login: origin("partner"), crawl: [origin("partner")], rail: true },
  {
    key: "customer",
    email: "manoj@uap-acme.dev",
    login: origin("app"),
    extra: [`${origin("app")}/o/${BETA}`, `${origin("auth")}/account`, `${origin("store")}/`, `${origin("store")}/checkout`],
    crawl: [origin("app"), origin("auth")],
    rail: true,
  },
];

// Never follow a link that ends a session, starts a guest session, downloads or acts.
const SKIP = /logout|log-out|sign-out|signout|guest|impersonat|download|export|\.pdf|\.csv|\/api\/|\/r\/|mailto:|tel:|javascript:/i;
// Two pages per pattern are enough: the same page for another row is the same layout.
const pattern = (u) =>
  u
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
    .replace(/\/\d+(?=\/|$|\?)/g, "/:n")
    .replace(/\/(product|products|policies|updates|org|o)\/[^/?]+/g, "/$1/:slug")
    .replace(/\?.*$/, (q) => (/(tab|view|section)=/.test(q) ? q : ""));

fs.mkdirSync(OUT, { recursive: true });
const report = { label: LABEL, browser: BROWSER, started: new Date().toISOString(), pages: [], consoleErrors: [], failures: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = (page) => page.waitForNetworkIdle({ idleTime: 400, timeout: 6000, concurrency: 1 }).catch(() => {});
const fileName = (u) =>
  u
    .replace(/^https?:\/\//, "")
    .replace(/\.workeasy360\.com/, "")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "id")
    .replace(/[^a-z0-9]+/gi, "_")
    .slice(0, 90);

/** Everything measured at one size: runs in the page. */
function measureInPage() {
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const styles = new Map();
  const getComputedStyle = (el) => {
    let s = styles.get(el);
    if (!s) {
      s = window.getComputedStyle(el);
      styles.set(el, s);
    }
    return s;
  };
  const rects = new Map();
  const rect = (el) => {
    let r = rects.get(el);
    if (!r) {
      r = el.getBoundingClientRect();
      rects.set(el, r);
    }
    return r;
  };
  const vis = (el) => {
    const r = rect(el);
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
    return !el.closest("[hidden],[aria-hidden='true'],[inert]");
  };
  const name = (e) => {
    const cls = String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className || "")
      .split(/\s+/)
      .filter(Boolean)
      .map((c) => c.replace(/^[A-Za-z]+-module(-scss)?__([A-Za-z0-9]+)__\w+$/, "$2").replace(/^(\w+?)_(\w+)__\w+$/, "$2"))
      .slice(0, 2)
      .join(".");
    const text = (e.getAttribute("aria-label") || e.textContent || "").trim().replace(/\s+/g, " ").slice(0, 30);
    return `${e.tagName.toLowerCase()}${cls ? "." + cls : ""}${text ? ` "${text}"` : ""}`;
  };
  // Inside something that scrolls on its own (a table wrapper, a chip row) or is
  // deliberately clipped by a parent: allowed to extend past the screen.
  // A clip by a full-width wrapper (the page shell) is not allowed: that is
  // content cut off, not a component that clips on purpose.
  const contained = (e) => {
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      const r = p.getBoundingClientRect();
      const fits = r.right <= vw + 1 && r.left >= -1;
      if (/(auto|scroll)/.test(s.overflowX) && fits) return true;
      if (/(hidden|clip)/.test(s.overflowX) && fits && r.width < vw * 0.95) return true;
      if (s.position === "fixed" && getComputedStyle(p).visibility === "hidden") return true;
    }
    return false;
  };
  const all = [...document.body.querySelectorAll("*")].filter((e) => !["SCRIPT", "STYLE", "svg", "path", "NOSCRIPT", "BR"].includes(e.tagName));
  const visible = all.filter(vis);
  const overflowPx = document.documentElement.scrollWidth - vw;
  const offscreen = [];
  for (const e of visible) {
    const r = e.getBoundingClientRect();
    if ((r.right > vw + 1 || r.left < -1) && !contained(e)) {
      const s = getComputedStyle(e);
      if (s.position === "fixed" && (r.right <= 0 || r.left >= vw)) continue; // a closed off-canvas drawer
      if (s.position === "absolute" && r.right <= -1000) continue; // parked off screen for screen readers only
      // The outermost offender only.
      const pr = e.parentElement ? rect(e.parentElement) : null;
      if (pr && (pr.right > vw + 1 || pr.left < -1) && e.parentElement !== document.body) continue;
      offscreen.push(`${name(e)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
    }
  }
  // What widens the page: hidden elements (a closed menu, an off-canvas panel)
  // still count towards the page's scroll width, so look at everything laid out.
  const culprits = [];
  if (overflowPx > 0) {
    // The deepest elements whose own content is wider than the screen.
    const wide = [...document.body.querySelectorAll("*")].filter((e) => e.scrollWidth > vw + 1 && getComputedStyle(e).display !== "none");
    const deepest = wide.filter((e) => !wide.some((o) => o !== e && e.contains(o)));
    deepest.slice(0, 3).forEach((e) => culprits.push(`content-wider: ${name(e)} scrollWidth=${e.scrollWidth} overflow=${getComputedStyle(e).overflowX}`));
    for (const e of document.body.querySelectorAll("*")) {
      const s = getComputedStyle(e);
      if (s.display === "none" || s.position === "fixed") continue;
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 1 && !contained(e)) {
        const parentR = e.parentElement ? e.parentElement.getBoundingClientRect() : null;
        // The outermost offender only: its parent fits.
        if (!parentR || parentR.right <= vw + 1 || e.parentElement === document.body) culprits.push(`${name(e)} right=${Math.round(r.right)}${s.visibility === "hidden" ? " (hidden)" : ""}`);
      }
    }
  }
  const textEls = visible.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
  const clipped = textEls
    .filter((e) => {
      const s = getComputedStyle(e);
      if (s.textOverflow === "ellipsis" || e.closest(".w360-visually-hidden,[class*='visually'],[class*='srOnly'],[class*='sr-only']")) return false;
      const hiddenX = /(hidden|clip)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1;
      const hiddenY = /(hidden|clip)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 2 && !s.webkitLineClamp?.match(/\d/);
      return (hiddenX || hiddenY) && e.clientWidth > 2 && e.clientHeight > 2;
    })
    .map(name);
  const interactive = visible.filter((e) => e.matches("a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=menuitem], summary"));
  const inlineLink = (e) => e.tagName === "A" && e.parentElement && /^(P|LI|SPAN|DD|TD|SMALL)$/.test(e.parentElement.tagName) && e.parentElement.textContent.trim().length > e.textContent.trim().length + 10;
  const underCache = new Map();
  const under = (min) => {
    if (underCache.has(min)) return underCache.get(min);
    const result = interactive
      .filter((e) => {
        if (inlineLink(e)) return false;
        // A "stretched" link: its ::after layer covers the card it sits in.
        const after = window.getComputedStyle(e, "::after");
        if (after.content !== "none" && after.position === "absolute") return false;
        if (e.matches("input[type=checkbox], input[type=radio]")) {
          const label = e.closest("label");
          if (label && label.getBoundingClientRect().height >= min) return false;
        }
        const r = e.getBoundingClientRect();
        return r.height < min || r.width < min;
      })
      .map((e) => {
        const r = e.getBoundingClientRect();
        return `${name(e)} ${Math.round(r.width)}x${Math.round(r.height)}`;
      });
    underCache.set(min, result);
    return result;
  };
  const tinyText = textEls.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 12).map((e) => `${name(e)} ${getComputedStyle(e).fontSize}`);
  // Overlap: a fixed or sticky bar covering focusable content that is not inside it.
  const main = document.querySelector("main") || document.body;
  const mr = main.getBoundingClientRect();
  const blocks = [...main.querySelectorAll("section, article, [class*='card' i], [class*='panel' i], table")].filter(vis);
  const widest = blocks.reduce((m, e) => Math.max(m, e.getBoundingClientRect().width), 0);
  return {
    overflowPx: Math.max(0, overflowPx),
    culprits: [...new Set(culprits)].slice(0, 6),
    offscreen: [...new Set(offscreen)].slice(0, 8),
    offscreenCount: offscreen.length,
    clipped: [...new Set(clipped)].slice(0, 8),
    clippedCount: clipped.length,
    targets24: [...new Set(under(24))].slice(0, 8),
    targets24Count: under(24).length,
    targets44Count: vw < 768 ? under(44).length : 0,
    tinyText: [...new Set(tinyText)].slice(0, 6),
    tinyTextCount: tinyText.length,
    mainWidth: Math.round(mr.width),
    widestBlock: Math.round(widest),
    usePct: Math.round((Math.min(widest || mr.width, vw) / vw) * 100),
    docHeight: document.documentElement.scrollHeight,
    vh,
    h1: [...document.querySelectorAll("h1")].filter(vis).map((e) => e.textContent.trim().slice(0, 60)),
  };
}

async function launch() {
  if (BROWSER === "firefox")
    return puppeteer.launch({
      browser: "firefox",
      executablePath: FIREFOX,
      headless: true,
      defaultViewport: { width: 1366, height: 768 },
      // Firefox cannot map hosts: every request goes through firefox-proxy.js.
      extraPrefsFirefox: {
        "network.proxy.type": 1,
        "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": FIREFOX_PROXY,
        "network.proxy.no_proxies_on": "",
        "network.proxy.allow_hijacking_localhost": true,
        "dom.security.https_first": false,
        "dom.security.https_only_mode": false,
        "network.stricttransportsecurity.preloadlist": false,
        "dom.security.https_first_schemeless": false,
        "dom.security.https_first_pbm": false,
        // Secure contexts, as https is in production (crypto.randomUUID needs
        // one); with that, Firefox would upgrade the pages' http requests as
        // mixed content, which the plain-http stack cannot serve.
        "dom.securecontext.allowlist": HOSTS.join(","),
        "security.mixed_content.upgrade_display_content": false,
        "security.mixed_content.block_active_content": false,
        "security.mixed_content.block_display_content": false,
        "layout.css.devPixelsPerPx": "1.0",
      },
    });
  return puppeteer.launch({
    executablePath: BROWSERS[BROWSER],
    headless: true,
    args: [
      `--host-resolver-rules=${HOSTS.map((h) => `MAP ${h} ${EDGE}`).join(",")}`,
      "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable",
      `--unsafely-treat-insecure-origin-as-secure=${HOSTS.map((h) => `http://${h}`).join(",")}`,
      "--no-first-run",
      "--force-color-profile=srgb",
      "--hide-scrollbars=false",
    ],
    defaultViewport: { width: 1366, height: 768 },
  });
}

async function signIn(page, base, email) {
  await page.goto(`${base}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[type="email"]', { visible: true, timeout: 60000 });
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  await Promise.all([page.waitForFunction(() => !location.pathname.startsWith("/login"), { timeout: 90000 }), page.click('button[type="submit"]')]);
  await settle(page);
}

async function linksOn(page, origins) {
  return page.evaluate((allowed) => {
    const out = [];
    const pick = (sel) => {
      for (const a of document.querySelectorAll(sel)) {
        if (!a.href || a.target === "_blank") continue;
        const u = new URL(a.href, location.href);
        if (!allowed.includes(u.origin)) continue;
        u.hash = "";
        out.push(u.toString());
      }
    };
    pick("nav a[href], header a[href], [role=tablist] a[href], aside a[href], footer a[href]");
    pick("main table a[href], main [role=row] a[href], main li a[href], main [class*='card' i] a[href]");
    return out;
  }, origins);
}

async function measurePage(page, persona, url, sizes, opts = {}) {
  const entry = { persona: persona.key, url, finalUrl: page.url(), rail: Boolean(opts.rail), sizes: {} };
  for (const [label, w, h] of SIZES.filter(([l]) => sizes.includes(l))) {
    await page.setViewport({ width: w, height: h });
    await sleep(w >= 2560 ? 260 : 160);
    try {
      entry.sizes[label] = await page.evaluate(measureInPage);
    } catch (err) {
      entry.sizes[label] = { error: err.message };
      continue;
    }
    if (!opts.rail && SHOTS.has(label)) {
      const dir = path.join(OUT, persona.key);
      fs.mkdirSync(dir, { recursive: true });
      const full = label === "390x844" || label === "1366x768";
      const fullH = Math.min(entry.sizes[label].docHeight || h, 3200);
      const file = path.join(dir, `${fileName(entry.finalUrl)}__${label}.${w >= 2560 ? "jpg" : "png"}`);
      await page
        .screenshot(full && fullH > h ? { path: file, clip: { x: 0, y: 0, width: w, height: fullH }, captureBeyondViewport: true } : { path: file, ...(w >= 2560 ? { type: "jpeg", quality: 70 } : {}) })
        .catch(() => {});
    }
  }
  return entry;
}

async function visit(page, url) {
  await page.setViewport({ width: 1366, height: 768 });
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForSelector("h1, main", { timeout: 15000 }).catch(() => {});
  await settle(page);
  await sleep(150);
  return res ? res.status() : 0;
}

async function runPersona(browser, persona) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" && !/status of (401|403|404|409)/.test(m.text())) report.consoleErrors.push(`${persona.key} ${page.url()} ${m.text().slice(0, 200)}`);
  });
  page.on("pageerror", (err) => report.consoleErrors.push(`${persona.key} ${page.url()} pageerror ${String(err.message).slice(0, 200)}`));
  const queue = [...(persona.start || [])];
  if (persona.email) {
    try {
      await signIn(page, persona.login, persona.email);
    } catch (err) {
      report.failures.push(`${persona.key}: sign-in ${err.message}`);
      await ctx.close();
      return;
    }
    queue.unshift(page.url());
  }
  queue.push(...(persona.extra || []));
  const seen = new Set();
  const perPattern = new Map();
  const sizes = QUICK ? QUICK_SIZES : SIZES.map(([l]) => l);
  const visited = [];
  while (queue.length && visited.length < MAX_PAGES) {
    const url = queue.shift();
    const key = url.replace(/\/$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    const pat = pattern(key);
    if ((perPattern.get(pat) || 0) >= 2) continue;
    let status;
    try {
      status = await visit(page, url);
    } catch (err) {
      report.failures.push(`${persona.key} ${url}: ${err.message.slice(0, 160)}`);
      continue;
    }
    const finalKey = page.url().replace(/\/$/, "");
    if (finalKey !== key) {
      if (seen.has(finalKey) && !visited.includes(url)) continue;
      seen.add(finalKey);
    }
    perPattern.set(pat, (perPattern.get(pat) || 0) + 1);
    for (const l of await linksOn(page, persona.crawl || [])) if (!SKIP.test(l) && !seen.has(l.replace(/\/$/, ""))) queue.push(l);
    const entry = await measurePage(page, persona, url, sizes);
    entry.status = status;
    report.pages.push(entry);
    visited.push(page.url());
    const worst = Object.values(entry.sizes).reduce((m, s) => Math.max(m, s.overflowPx || 0), 0);
    console.log(`${new Date().toISOString().slice(11, 19)} ${persona.key} ${entry.finalUrl} status=${status} maxOverflow=${worst}`);
  }
  // The sidebar collapsed to its icon rail: the consoles again at laptop and desktop sizes.
  if (persona.rail) {
    const toggle = await page.$("button[aria-pressed][class*='railToggle']");
    if (toggle) {
      await page.setViewport({ width: 1366, height: 768 });
      await page.evaluate(() => {
        const b = document.querySelector("button[aria-pressed][class*='railToggle']");
        if (b && b.getAttribute("aria-pressed") === "false") b.click();
      });
      for (const url of visited.slice(0, 12)) {
        try {
          await visit(page, url);
        } catch {
          continue;
        }
        const entry = await measurePage(page, persona, url, RAIL_SIZES, { rail: true });
        report.pages.push(entry);
      }
      await page.evaluate(() => {
        const b = document.querySelector("button[aria-pressed][class*='railToggle']");
        if (b && b.getAttribute("aria-pressed") === "true") b.click();
      });
      console.log(`${persona.key} rail pass done`);
    } else report.failures.push(`${persona.key}: no rail toggle found`);
  }
  await ctx.close();
}

(async () => {
  const browser = await launch();
  try {
    for (const persona of PERSONAS) {
      if (ONLY.length && !ONLY.includes(persona.key)) continue;
      await runPersona(browser, persona);
      fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 1));
    }
  } finally {
    await browser.close();
    report.finished = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 1));
    console.log(`\n${report.pages.length} page measurements, ${report.failures.length} failures, ${report.consoleErrors.length} console errors -> ${OUT}`);
  }
})();
