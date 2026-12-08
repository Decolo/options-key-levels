// 验证用：读 py_dump.py 记录的原始响应，用 JS 移植版重新组装，逐字段对比。
// 用法: node verify/js_compare.mjs /tmp/cmp_nvda.json
import fs from "node:fs";
import { assemble } from "../worker/analyze.js";

const rec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));

let meta = null;
let chart = null;
const chains = new Map();

for (const [url, body] of Object.entries(rec.urls)) {
  if (url.includes("/v8/finance/chart/")) {
    chart = JSON.parse(body);
    continue;
  }
  if (!url.includes("/v7/finance/options/")) continue;
  const r = JSON.parse(body).optionChain.result[0];
  const m = url.match(/[?&]date=(\d+)/);
  if (m) chains.set(Number(m[1]), r.options[0]);
  else meta = r;
}
if (meta && meta.options && meta.options.length) {
  const first = meta.options[0].expirationDate;
  if (!chains.has(first)) chains.set(first, meta.options[0]);
}
if (!meta || !chart) throw new Error("recorded raw incomplete");

const js = assemble(rec.sym, { meta, chains, chart }, rec.today);
const py = rec.bundle;

const diffs = [];
function walk(a, b, path) {
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > 1e-9) diffs.push([path, a, b]);
    return;
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    if (a !== b) diffs.push([path, a, b]);
    return;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    diffs.push([path, JSON.stringify(a).slice(0, 60), JSON.stringify(b).slice(0, 60)]);
    return;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) diffs.push([path + ".length", a.length, b.length]);
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) walk(a[i], b[i], `${path}[${i}]`);
    return;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (!(k in a)) { diffs.push([`${path}.${k}`, "<missing>", b[k]]); continue; }
    if (!(k in b)) { diffs.push([`${path}.${k}`, a[k], "<missing>"]); continue; }
    walk(a[k], b[k], `${path}.${k}`);
  }
}
walk(py, js, "");

console.log(`compared fields for ${rec.sym} (today ${rec.today})`);
console.log(`js: spot=${js.spot} short=${js.short.floor_main.strike}~${js.short.ceil_main.strike} core_pc=${js.short.core_pc} front_iv=${js.front_iv}`);
if (!diffs.length) {
  console.log("RESULT: IDENTICAL");
} else {
  console.log(`RESULT: ${diffs.length} DIFFS`);
  for (const [p, a, b] of diffs.slice(0, 60)) {
    console.log(`  ${p}\n    py: ${JSON.stringify(a)}\n    js: ${JSON.stringify(b)}`);
  }
  if (diffs.length > 60) console.log(`  ... ${diffs.length - 60} more`);
}
