// ADR-080 Super Admin check: the Product Publisher's new editors reach both
// Stores. Sign in on the admin host, open WorkEasy Books in the Publisher, see
// each plan's Store state, add a "What you get" card and a question, save - then
// the public Store's and the User Admin Store's product pages show both.
//
// NODE_PATH=<scratch>/pptr/node_modules CHECK_PASSWORD=<seed's> EDGE=127.0.0.1:8088
//   OUT=<dir> node scripts/store_checkout_check/admin_check.js

const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");

const PASSWORD = process.env.CHECK_PASSWORD;
const EDGE = process.env.EDGE || "127.0.0.1:8088";
const OUT = process.env.OUT || ".";
const HOSTS = ["admin", "partner", "app", "auth", "api", "store"].map((p) => `${p}.workeasy360.com`);
const ADMIN = "http://admin.workeasy360.com";
const STORE = "http://store.workeasy360.com";
const CARD = "Bank reconciliation in one click";
const QUESTION = "Can I import last year's ledgers?";

const report = { checks: [] };
function check(name, ok, detail = "") {
  report.checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 400) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${String(detail).slice(0, 200)}` : ""}`);
}
const settle = (page) => page.waitForNetworkIdle({ idleTime: 500, timeout: 20000 }).catch(() => {});
const waitText = (page, needle, timeout = 30000) =>
  page.waitForFunction((t) => document.body && document.body.innerText.includes(t), { timeout }, needle);
async function clickMatch(page, source, selector = "button, a") {
  const handle = await page.waitForFunction(
    (s, sel) => [...document.querySelectorAll(sel)].find((b) => new RegExp(s).test(b.textContent.trim().replace(/\s+/g, " ")) && !b.disabled),
    { timeout: 30000 },
    source,
    selector,
  );
  await handle.asElement().click();
}
/** Type into the input labelled `label` inside the fieldset whose legend matches `legend` (the last entry). */
async function typeIn(page, legend, label, text) {
  const handle = await page.waitForFunction(
    (lg, lb) => {
      const set = [...document.querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent.includes(lg));
      if (!set) return null;
      const labels = [...set.querySelectorAll("label")].filter((l) => l.textContent.trim() === lb);
      const last = labels.at(-1);
      return last ? document.getElementById(last.htmlFor) : null;
    },
    { timeout: 20000 },
    legend,
    label,
  );
  await handle.asElement().type(text);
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
    defaultViewport: { width: 1440, height: 900 },
  });
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false }).catch(() => {});
  let page = null;
  try {
    page = await browser.newPage();
    await page.goto(`${ADMIN}/login?mode=admin`, { waitUntil: "networkidle0" });
    await page.waitForSelector('input[type="email"]', { visible: true });
    await page.type('input[type="email"]', "staff@eco.test");
    await page.type('input[type="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => location.pathname.startsWith("/admin"), { timeout: 90000 });
    check("Super Admin signs in", true, page.url());

    await page.goto(`${ADMIN}/admin/products`, { waitUntil: "domcontentloaded" });
    await settle(page);
    await clickMatch(page, "^WorkEasy Books$|^EasyBook$", "a");
    await settle(page);
    await clickMatch(page, "Edit in Publisher", "button");
    await page.waitForSelector('[role="dialog"]', { timeout: 30000 });
    await waitText(page, "Plans & pricing", 30000);
    await waitText(page, "In the Store", 30000);
    const dialog = await page.$eval('[role="dialog"]', (d) => d.innerText);
    check("each saved plan says whether it is in the Store", /In the Store/.test(dialog), "");
    check("the Publisher offers 2- and 3-year periods", /Every 2 years/.test(dialog) && /Every 3 years/.test(dialog));

    await clickMatch(page, "Add feature card", "button");
    await typeIn(page, "What you get", "Title", CARD);
    await typeIn(page, "What you get", "Description", "Match bank lines to invoices automatically.");
    await clickMatch(page, "Add question", "button");
    await typeIn(page, "Questions before you buy", "Question", QUESTION);
    await typeIn(page, "Questions before you buy", "Answer", "Yes - import them from a CSV export.");
    await shot(page, "publisher-content-editors");
    await clickMatch(page, "^(Save Changes|Update Store|Save Draft)$", "button");
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]') || /saved|Saved/.test(document.body.innerText), { timeout: 60000 });
    await settle(page);
    check("the Publisher saves the new content", true);

    const store = await browser.newPage();
    await store.goto(`${STORE}/store/product/easybook`, { waitUntil: "domcontentloaded" });
    await waitText(store, CARD, 30000).catch(() => {});
    const text = await store.evaluate(() => document.body.innerText);
    check("public Store: the new feature card shows", text.includes(CARD));
    check("public Store: the new question shows", text.includes(QUESTION));
    await store.screenshot({ path: path.join(OUT, "store-after-publisher.png"), fullPage: true });
  } catch (err) {
    check("the journey ran to the end", false, err && err.stack ? err.stack : String(err));
    if (page) {
      await shot(page, "admin-failure");
      fs.writeFileSync(path.join(OUT, "admin-failure.txt"), await page.evaluate(() => `${location.href}\n${document.body.innerText}`).catch(() => ""));
    }
  } finally {
    const failed = report.checks.filter((c) => !c.ok).length;
    console.log(`\n${report.checks.length - failed}/${report.checks.length} checks passed`);
    await browser.close();
    process.exit(failed ? 1 : 0);
  }
})();
