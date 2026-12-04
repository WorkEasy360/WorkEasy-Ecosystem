// Summarize a responsive audit report (audit.js), or compare two.
//
//   node scripts/responsive_check/summarize.js <dir>/before/report.json [<dir>/after/report.json] [--detail]
//
// Faults counted per page and size: page sideways scroll, content off screen
// (outside a scroll region), clipped text, touch targets under 24 px, text under
// 12 px. Wide-screen use (how much of a 1920+ screen the widest block takes) is
// reported, not counted: a sign-in card is meant to be narrow.

const fs = require("node:fs");

const [a, b] = process.argv.slice(2).filter((x) => !x.startsWith("--"));
const detail = process.argv.includes("--detail");
const load = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const short = (u) => u.replace(/^https?:\/\//, "").replace(".workeasy360.com", "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ":id");

function faults(report) {
  const rows = [];
  for (const p of report.pages) {
    for (const [size, m] of Object.entries(p.sizes)) {
      if (m.error) continue;
      rows.push({
        persona: p.persona,
        page: short(p.finalUrl) + (p.rail ? " [rail]" : ""),
        size,
        overflow: m.overflowPx > 0 ? 1 : 0,
        overflowPx: m.overflowPx,
        culprits: m.culprits || [],
        offscreen: m.offscreenCount > 0 ? 1 : 0,
        offscreenList: m.offscreen,
        clipped: m.clippedCount,
        clippedList: m.clipped,
        targets: m.targets24Count,
        targetList: m.targets24,
        tiny: m.tinyTextCount,
        tinyList: m.tinyText,
        use: m.usePct,
      });
    }
  }
  return rows;
}

function totals(rows) {
  const t = { measurements: rows.length, pages: new Set(rows.map((r) => r.page)).size, overflow: 0, offscreen: 0, clipped: 0, targets: 0, tiny: 0 };
  for (const r of rows) {
    t.overflow += r.overflow;
    t.offscreen += r.offscreen;
    t.clipped += r.clipped ? 1 : 0;
    t.targets += r.targets ? 1 : 0;
    t.tiny += r.tiny ? 1 : 0;
  }
  return t;
}

function byPage(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = `${r.persona} ${r.page}`;
    const e = m.get(k) || { overflowSizes: [], maxPx: 0, culprits: new Set(), offscreen: new Set(), clipped: new Set(), targets: new Set(), tiny: new Set(), wideUse: null };
    if (r.overflow) {
      e.overflowSizes.push(r.size);
      e.maxPx = Math.max(e.maxPx, r.overflowPx);
      r.culprits.forEach((c) => e.culprits.add(c.replace(/ right=\d+/, "")));
    }
    if (r.offscreen) r.offscreenList.forEach((c) => e.offscreen.add(c.replace(/ \[.*\]$/, "")));
    r.clippedList.forEach((c) => e.clipped.add(c));
    r.targetList.forEach((c) => e.targets.add(c.replace(/ \d+x\d+$/, "")));
    r.tinyList.forEach((c) => e.tiny.add(c));
    if (r.size === "2560x1440") e.wideUse = r.use;
    m.set(k, e);
  }
  return m;
}

const A = faults(load(a));
console.log("BEFORE/RUN", JSON.stringify(totals(A)));
if (b) {
  const B = faults(load(b));
  console.log("AFTER     ", JSON.stringify(totals(B)));
}
const rows = b ? faults(load(b)) : A;
const pages = byPage(rows);
const list = (s) => [...s].slice(0, 4).join(" | ");
for (const [k, e] of pages) {
  const bad = e.overflowSizes.length || e.offscreen.size || e.clipped.size;
  if (!bad && !detail) continue;
  console.log(`\n${k}  (2560 use ${e.wideUse}%)`);
  if (e.overflowSizes.length) console.log(`  SIDEWAYS ${e.maxPx}px at ${e.overflowSizes.join(",")}: ${list(e.culprits)}`);
  if (e.offscreen.size) console.log(`  OFFSCREEN ${list(e.offscreen)}`);
  if (e.clipped.size) console.log(`  CLIPPED ${list(e.clipped)}`);
  if (detail && e.targets.size) console.log(`  TARGETS<24 ${list(e.targets)}`);
  if (detail && e.tiny.size) console.log(`  TINY ${list(e.tiny)}`);
}
