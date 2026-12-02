// Publish/Store real-browser check (2026-12-02, HRMS): Super Admin and every
// Store tell the same story, and the Store shows each product's own logo.
//
//  1. Super Admin uploads logos (drawn here on a canvas: two wide wordmarks
//     and a square mark) through the admin API, as the Product Manager does.
//  2. Products: a published product without WorkEasy360 sign-in reads
//     "Waiting for sign-in", not "Published"; its page explains why.
//  3. Publishing a draft whose sign-in is not connected is refused with the
//     exact requirement - nothing is published as "Coming soon".
//  4. The Store: cards show the uploaded logos (a wide one included); the
//     waiting product is announced Coming Soon with its own logo.
//
// NODE_PATH=<scratch>/pptr/node_modules CHECK_PASSWORD=<seed's> EDGE=127.0.0.1:8088
//   OUT=<dir> node scripts/publish_check/check.js

const path = require("node:path");
const puppeteer = require("puppeteer-core");

const PASSWORD = process.env.CHECK_PASSWORD;
const EDGE = process.env.EDGE || "127.0.0.1:8088";
const OUT = process.env.OUT || ".";
const HOSTS = ["admin", "partner", "app", "auth", "api", "store"].map((p) => `${p}.workeasy360.com`);
const ADMIN = "http://admin.workeasy360.com";
const STORE = "http://store.workeasy360.com";

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${String(detail).slice(0, 240)}` : ""}`);
}
const settle = (page) => page.waitForNetworkIdle({ idleTime: 500, timeout: 20000 }).catch(() => {});
const waitText = (page, needle, timeout = 30000) =>
  page.waitForFunction((t) => document.body && document.body.innerText.includes(t), { timeout }, needle).then(
    () => true,
    () => false,
  );

/** In the admin page: draw a logo and upload it to one product (the Product Manager's own route). */
async function uploadLogo(page, productId, { width, height, text, colour }) {
  return page.evaluate(
    async (id, w, h, label, fill) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext("2d");
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, w, h);
      g.fillStyle = fill;
      g.beginPath();
      g.arc(h / 2, h / 2, h / 2 - 12, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = w > h ? "#14283c" : "#ffffff";
      g.font = `bold ${Math.round(h * 0.45)}px Segoe UI, Arial, sans-serif`;
      g.textBaseline = "middle";
      g.textAlign = w > h ? "left" : "center";
      g.fillText(label, w > h ? h + 10 : w / 2, h / 2);
      const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
      const csrf = (document.cookie.match(/(?:^|; )w360_csrf=([^;]+)/) || [])[1] || "";
      const res = await fetch(`/api/v1/admin/products/${id}/media?kind=logo`, {
        method: "POST",
        headers: { "Content-Type": "image/png", "X-CSRFToken": decodeURIComponent(csrf) },
        body: blob,
        credentials: "include",
      });
      return res.status;
    },
    productId,
    width,
    height,
    text,
    colour,
  );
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
  const shot = (page, name, fullPage = false) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage }).catch(() => {});
  try {
    const page = await browser.newPage();
    await page.goto(`${ADMIN}/login?mode=admin`, { waitUntil: "networkidle0" });
    await page.waitForSelector('input[type="email"]', { visible: true });
    await page.type('input[type="email"]', "staff@eco.test");
    await page.type('input[type="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => location.pathname.startsWith("/admin"), { timeout: 90000 });
    check("Super Admin signs in", true);

    // --- 1. logos, through the admin API ------------------------------------------------
    const consoleData = await page.evaluate(async () => (await fetch("/api/v1/admin/products/console", { credentials: "include" })).json());
    const byCode = Object.fromEntries(consoleData.products.map((p) => [p.code, p]));
    check("the seeded products are listed", byCode.hr_desk && byCode.field_notes && byCode.easy_crm, Object.keys(byCode).join(","));
    const uploads = [
      ["easy_crm", { width: 600, height: 200, text: "CRM", colour: "#008c45" }],
      ["hr_desk", { width: 600, height: 200, text: "HR Desk", colour: "#2563eb" }],
      ["field_notes", { width: 600, height: 200, text: "Notes", colour: "#ea580c" }],
      ["easybook", { width: 256, height: 256, text: "B", colour: "#7c3aed" }],
    ];
    for (const [code, logo] of uploads) {
      if (!byCode[code]) continue;
      const status = await uploadLogo(page, byCode[code].id, logo);
      check(`logo uploaded for ${code}`, status === 201, status);
    }
    check(
      "the console reports sign-in readiness per product",
      byCode.hr_desk.sign_in_ready === false && byCode.easy_crm.sign_in_ready === true,
      JSON.stringify({ hr_desk: byCode.hr_desk.sign_in_ready, easy_crm: byCode.easy_crm.sign_in_ready }),
    );

    // --- 2. Products says the truth -------------------------------------------------------
    await page.goto(`${ADMIN}/admin/products`, { waitUntil: "domcontentloaded" });
    await waitText(page, "HR Desk");
    await settle(page);
    const rowText = (name) =>
      page.evaluate((n) => [...document.querySelectorAll("tr")].find((r) => r.innerText.includes(n))?.innerText ?? "", name);
    const hrRow = await rowText("HR Desk");
    check("HR Desk reads Waiting for sign-in", hrRow.includes("Waiting for sign-in") && !/\bPublished\b/.test(hrRow), hrRow.replace(/\s+/g, " "));
    const crmRow = await rowText("Easy CRM");
    check("a product on sale still reads Published", crmRow.includes("Published"), crmRow.replace(/\s+/g, " "));
    await shot(page, "admin-products-1440");

    await page.goto(`${ADMIN}/admin/products/${byCode.hr_desk.id}`, { waitUntil: "domcontentloaded" });
    check("its page explains why it is not on sale", await waitText(page, "Published, but not on sale yet"));
    await settle(page);
    await shot(page, "admin-hr-desk-1440");

    // --- 3. Publish refuses what the Store could not sell ----------------------------------
    await page.goto(`${ADMIN}/admin/products`, { waitUntil: "domcontentloaded" });
    await waitText(page, "Field Notes");
    await settle(page);
    await page.click('button[aria-label="Actions for Field Notes"]');
    const publish = await page.waitForFunction(
      () => [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === "Publish"),
      { timeout: 10000 },
    );
    await publish.asElement().click();
    const refused = await waitText(page, "WorkEasy360 sign-in connected");
    check("Publish is refused with the exact requirement", refused);
    await settle(page);
    await shot(page, "admin-publish-refused-1440");
    const fieldNotes = await page.evaluate(async () => (await fetch("/api/v1/admin/products/console", { credentials: "include" })).json());
    const notes = fieldNotes.products.find((p) => p.code === "field_notes");
    check("nothing was published", notes.status === "draft" && notes.listing === "hidden", `${notes.status}/${notes.listing}`);

    // --- 4. The Store ------------------------------------------------------------------------
    const store = await browser.newPage();
    await store.goto(`${STORE}/`, { waitUntil: "networkidle0" });
    await waitText(store, "HR Desk");
    await settle(store);
    const cards = await store.evaluate(() =>
      [...document.querySelectorAll("li")]
        .filter((li) => li.querySelector('a[aria-label^="View details"]'))
        .map((li) => {
          const img = li.querySelector("img");
          return {
            name: li.querySelector('a[aria-label^="View details"]').getAttribute("aria-label").replace("View details: ", ""),
            logo: img ? { src: img.getAttribute("src"), loaded: img.complete && img.naturalWidth > 0, box: img.parentElement.getBoundingClientRect().width } : null,
            text: li.innerText.replace(/\s+/g, " "),
          };
        }),
    );
    console.log(JSON.stringify(cards, null, 1));
    const crmCard = cards.find((c) => /CRM/.test(c.name));
    check("Easy CRM's card shows its uploaded wide logo, not an icon", crmCard?.logo?.loaded && crmCard.logo.box > 60, JSON.stringify(crmCard?.logo));
    const hrCard = cards.find((c) => c.name === "HR Desk");
    check("HR Desk is announced Coming Soon", hrCard && /Coming Soon/i.test(hrCard.text), hrCard?.text);
    check("HR Desk's card shows its own logo", hrCard?.logo?.loaded, JSON.stringify(hrCard?.logo));
    check("Field Notes (never published) is not on the Store", !cards.some((c) => c.name === "Field Notes"));
    await shot(store, "store-home-1440");
    await store.evaluate(() => document.querySelector("#products")?.scrollIntoView());
    await shot(store, "store-cards-1440");

    await store.goto(`${STORE}/store/product/hr-desk`, { waitUntil: "networkidle0" }).catch(() => {});
    if (!(await waitText(store, "HR Desk", 8000))) await store.goto(`${STORE}/product/hr-desk`, { waitUntil: "networkidle0" });
    await settle(store);
    const header = await store.evaluate(() => {
      const img = document.querySelector("main img");
      return img ? { src: img.getAttribute("src"), loaded: img.complete && img.naturalWidth > 0 } : null;
    });
    check("HR Desk's product page shows its logo", header?.loaded, JSON.stringify(header));
    check("and sells nothing yet", (await waitText(store, "Not on sale yet", 5000)) && !(await store.$('a[href*="checkout"]')));
    await shot(store, "store-hr-desk-1440");

    await store.setViewport({ width: 390, height: 844 });
    await store.goto(`${STORE}/`, { waitUntil: "networkidle0" });
    await store.evaluate(() => document.querySelector("#products")?.scrollIntoView());
    await settle(store);
    await shot(store, "store-cards-390");
  } catch (err) {
    check("the check ran to the end", false, err && err.stack);
  } finally {
    await browser.close();
  }
  console.log(failed ? `RESULT ${failed} failed` : "RESULT all passed");
  process.exit(failed ? 1 : 0);
})();
