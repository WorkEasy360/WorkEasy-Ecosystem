// Before/after screenshots for the seat policy (ADR-084) - not part of CI.
//
//   CHECK_PASSWORD=... BASE=http://127.0.0.1:3999 SLUG=<org slug> PRODUCT_ID=<easy_crm id> \
//   LABEL=before|after OUT=<folder> NODE_PATH=<scratch>/pptr/node_modules node shots.js
//
// Against the production build and a backend on the scratch database that
// prepare.py built (the same database before and after the upgrade). Takes:
//   admin-publisher-*   the Super Admin's Product Publisher for Easy CRM (seat
//                       area, the plan card, its advanced settings);
//   org-products-*      the owner's /o/<org>/settings/products at 1440 and 390;
//   member-apps         a plain member's My Apps (can they open Easy CRM?).
// It also prints the text of the seat screen so the report can quote it.

const fs = require("fs");
const os = require("os");
const path = require("path");
const puppeteer = require("puppeteer-core");

const BASE = process.env.BASE || "http://127.0.0.1:3999";
const { SLUG, PRODUCT_ID, CHECK_PASSWORD: PASSWORD } = process.env;
const LABEL = process.env.LABEL || "shot";
const OUT = process.env.OUT || path.join(os.tmpdir(), "seat-shots");
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (page) => page.evaluate(() => document.body.innerText);

async function waitForText(page, needle, timeout = 60000) {
  await page.waitForFunction((n) => document.body.innerText.includes(n), { timeout }, needle);
}

async function signIn(browser, url, email) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(`${BASE}${url}`, { waitUntil: "networkidle0" });
  await page.waitForSelector('input[type="email"]', { visible: true });
  await page.type('input[type="email"]', email);
  await page.type('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => !location.pathname.startsWith("/login"), { timeout: 90000 });
  await sleep(1500);
  return page;
}

async function clickButton(page, pattern) {
  const ok = await page.evaluate((src) => {
    const re = new RegExp(src);
    const b = [...document.querySelectorAll("button, summary")].find((el) => re.test(el.innerText.trim()));
    if (!b) return false;
    b.scrollIntoView({ block: "center" });
    b.click();
    return true;
  }, pattern.source);
  await sleep(600);
  return ok;
}

async function scrollToHeading(page, pattern) {
  return page.evaluate((src) => {
    const re = new RegExp(src);
    const h = [...document.querySelectorAll("h1, h2, h3, h4, legend")].find((el) => re.test(el.innerText.trim()));
    if (!h) return false;
    h.scrollIntoView({ block: "start" });
    return true;
  }, pattern.source);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: true,
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), "w360-seat-shots-")),
    args: ["--no-sandbox"],
  });
  const shot = (page, name, fullPage = false) =>
    page.screenshot({ path: path.join(OUT, `${LABEL}-${name}.png`), fullPage });
  const report = {};
  try {
    // ---- the Super Admin's Product Publisher ----
    const admin = await signIn(browser, "/login?mode=admin", "staff@browser.test");
    await admin.setViewport({ width: 1440, height: 1000 });
    await admin.goto(`${BASE}/admin/products/${PRODUCT_ID}`, { waitUntil: "networkidle0" });
    await waitForText(admin, "Edit in Publisher");
    await clickButton(admin, /^Edit in Publisher$/);
    await admin.waitForSelector('[role="dialog"]', { visible: true });
    await sleep(1500);
    await shot(admin, "admin-publisher-top");
    if (await scrollToHeading(admin, /Seats & access/)) {
      await sleep(400);
      await shot(admin, "admin-publisher-seats");
    }
    if (await scrollToHeading(admin, /^(\d\s*)?Plans/)) {
      await sleep(400);
      await shot(admin, "admin-publisher-plans");
    }
    report.publisherHasSeatArea = (await text(admin)).includes("Seats & access");
    // The plan card's own seat and trial settings (ADR-084: not under Advanced).
    const summary = await admin.evaluate(() => {
      const s = document.querySelector('[aria-label^="Summary of"]');
      const card = [...document.querySelectorAll("label, legend, span")].find((el) => el.innerText.trim() === "Included seats");
      (card || s)?.scrollIntoView({ block: "start" });
      return s ? s.innerText.replace(/\s+/g, " ") : null;
    });
    if (summary !== null) {
      report.planSummary = summary;
      await sleep(400);
      await shot(admin, "admin-publisher-plan-seats");
    }
    if (await clickButton(admin, /Advanced plan settings/)) await shot(admin, "admin-publisher-plan-advanced");

    // ---- the owner's product access screen ----
    const owner = await signIn(browser, "/login", "owner@acme-seats.dev");
    await owner.goto(`${BASE}/o/${SLUG}/settings/products`, { waitUntil: "networkidle0" });
    await waitForText(owner, "Easy CRM");
    await sleep(1500);
    await shot(owner, "org-products-1440", true);
    report.orgProducts = (await owner.evaluate(() => (document.querySelector("main") || document.body).innerText)).slice(0, 2500);
    if (LABEL === "after") {
      // Bulk: the owner selects two members and gives both access at once.
      const picked = await owner.evaluate(() => {
        const boxes = [...document.querySelectorAll('input[type="checkbox"]')].filter((b) =>
          /^Select (Ravi|Meera)/.test(b.getAttribute("aria-label") || ""),
        );
        boxes.forEach((b) => b.click());
        return boxes.length;
      });
      await sleep(600);
      await shot(owner, "org-products-bulk-selected", true);
      if (picked && (await clickButton(owner, /^Assign access \(2\)$/))) {
        await sleep(2000);
        await shot(owner, "org-products-bulk-done", true);
        report.afterBulk = (await owner.evaluate(() => (document.querySelector("main") || document.body).innerText)).slice(0, 1500);
      } else report.afterBulk = `selected ${picked}; bulk button not found`;
    }
    await owner.setViewport({ width: 390, height: 844 });
    await sleep(800);
    await shot(owner, "org-products-390", true);

    // ---- a plain member's apps ----
    const member = await signIn(browser, "/login", "neha@acme-seats.dev");
    await member.goto(`${BASE}/o/${SLUG}/apps`, { waitUntil: "networkidle0" });
    await waitForText(member, "Easy CRM");
    await sleep(1500);
    await shot(member, "member-apps", true);
    report.memberApps = (await member.evaluate(() => (document.querySelector("main") || document.body).innerText)).slice(0, 1500);
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(OUT, `${LABEL}-report.json`), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    await browser.close();
  }
})();
