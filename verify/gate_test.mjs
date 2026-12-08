// 离线测试：不联网，直接喂 Worker 的分析函数，验证数据质量闸门与 IV 可用性标记。
// 用法: node verify/gate_test.mjs /tmp/cmp_SPY.json
import fs from "node:fs";
import { assemble, cleanAtmIv, chainQuality } from "../worker/analyze.js";

const rec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));

let meta = null;
let chart = null;
const chains = new Map();
for (const [url, body] of Object.entries(rec.urls)) {
  if (url.includes("/v8/finance/chart/")) { chart = JSON.parse(body); continue; }
  if (!url.includes("/v7/finance/options/")) continue;
  const r = JSON.parse(body).optionChain.result[0];
  const m = url.match(/[?&]date=(\d+)/);
  if (m) chains.set(Number(m[1]), r.options[0]);
  else meta = r;
}
if (meta?.options?.length) {
  const first = meta.options[0].expirationDate;
  if (!chains.has(first)) chains.set(first, meta.options[0]);
}

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

// 1. 健康数据：正常组装，IV 可用
const healthy = assemble(rec.sym, { meta, chains, chart }, rec.today);
check("健康数据可组装", healthy.iv_available === true,
  `front_iv=${healthy.front_iv} back_iv=${healthy.back_iv} floor=${healthy.short.floor_main.strike} ceil=${healthy.short.ceil_main.strike}`);
check("健康数据 OI 非零", healthy.short.strike_bars.some((b) => b.tot_oi > 0),
  `max tot_oi=${Math.max(...healthy.short.strike_bars.map((b) => b.tot_oi))}`);

// 2. 降级链（模拟 Yahoo 深夜：OI 全 0、bid/ask 全 0、IV 占位）→ 不整体报错，
//    但两个窗口都必须标 oi_available=false，IV 标不可用
const degraded = new Map();
for (const [ts, blk] of chains) {
  const strip = (rows) => rows.map((r) => ({
    ...r,
    openInterest: 0,
    bid: 0,
    ask: 0,
    impliedVolatility: 0.500005,
  }));
  degraded.set(ts, {
    ...blk,
    calls: strip(blk.calls || []),
    puts: strip(blk.puts || []),
  });
}
let threw = null;
let degBundle = null;
try {
  degBundle = assemble(rec.sym, { meta, chains: degraded, chart }, rec.today);
} catch (e) {
  threw = String(e.message || e);
}
check("降级链：不整体报错（价格仍可用）", threw === null, `threw=${threw}`);
if (degBundle) {
  check("降级链：两窗口标不可用",
    degBundle.short.oi_available === false && degBundle.swing.oi_available === false,
    `short=${degBundle.short.oi_available} swing=${degBundle.swing.oi_available}`);
  check("降级链：IV 标不可用", degBundle.iv_available === false && degBundle.front_iv === null,
    `iv_available=${degBundle.iv_available} front_iv=${degBundle.front_iv}`);
  check("降级链：顶层 oi_degraded 标记", degBundle.oi_degraded === true, `oi_degraded=${degBundle.oi_degraded}`);
  check("降级链：现价与涨跌仍真实", degBundle.spot > 0 && typeof degBundle.chg_pct === "number",
    `spot=${degBundle.spot} chg=${degBundle.chg_pct}`);
  check("降级链：30日历史仍在", Array.isArray(degBundle.history) && degBundle.history.length > 0,
    `history=${degBundle.history?.length} 天`);
  check("降级链：regime 说明降级", degBundle.regime.tag.includes("暂不可用"), degBundle.regime.tag);
}

// 3. 占位 IV 不得被当成真值
const spot = healthy.spot;
const block = chains.get([...chains.keys()][0]);
const ivDegraded = cleanAtmIv(
  { calls: block.calls.map((r) => ({ ...r, bid: 0, ask: 0, impliedVolatility: 0.500005 })),
    puts: block.puts.map((r) => ({ ...r, bid: 0, ask: 0, impliedVolatility: 1e-5 })) },
  spot
);
check("无报价时 IV 返回 null", ivDegraded === null, `got=${ivDegraded}`);

const ivHealthy = cleanAtmIv(block, spot);
check("有报价时 IV 正常", typeof ivHealthy === "number" && ivHealthy > 0, `got=${ivHealthy}`);

// 4. chainQuality 能区分健康与降级
const qHealthy = chainQuality(block);
const qDegraded = chainQuality({ calls: degraded.get([...degraded.keys()][0]).calls, puts: degraded.get([...degraded.keys()][0]).puts });
check("chainQuality 区分健康/降级", qHealthy.oi > 0 && qHealthy.quoted > 0 && qDegraded.oi === 0 && qDegraded.quoted === 0,
  `healthy oi=${qHealthy.oi} quoted=${qHealthy.quoted} | degraded oi=${qDegraded.oi} quoted=${qDegraded.quoted}`);

// 5. OI 有但报价全无：IV 标不可用，但价位仍可输出
const noQuote = new Map();
for (const [ts, blk] of chains) {
  const strip = (rows) => rows.map((r) => ({ ...r, bid: 0, ask: 0 }));
  noQuote.set(ts, { ...blk, calls: strip(blk.calls || []), puts: strip(blk.puts || []) });
}
const partial = assemble(rec.sym, { meta, chains: noQuote, chart }, rec.today);
check("有 OI 无报价：IV 标不可用且价位保留",
  partial.iv_available === false && partial.front_iv === null && partial.short.floor_main.oi > 0,
  `iv_available=${partial.iv_available} front_iv=${partial.front_iv} floor=${partial.short.floor_main.strike} oi=${partial.short.floor_main.oi}`);
check("有 OI 无报价：regime 提示不可用", partial.regime.tag.includes("IV 暂不可用"), partial.regime.tag);

// 6. 健康数据：两个窗口的 oi_available 都应为 true
check("健康数据两窗口 oi_available",
  partial.short.oi_available === true && partial.swing.oi_available === true,
  `short=${partial.short.oi_available} swing=${partial.swing.oi_available}`);

// 7. 仅近端链降级（实测场景：短窗口 OI 全 0、波段正常）→ 不整体报错，短窗口标不可用
// 短窗口取的是 dte 3-16 的到期日，波段取 24-65，所以按 dte 区间清零
const dteOf = (ts) => {
  const d = new Date(ts * 1000).toISOString().slice(0, 10);
  return Math.round((Date.parse(d) - Date.parse(rec.today)) / 86400000);
};
const nearOnly = new Map();
for (const [ts, blk] of chains) {
  const dte = dteOf(ts);
  if (dte < 3 || dte > 16) { nearOnly.set(ts, blk); continue; }
  const strip = (rows) => rows.map((r) => ({ ...r, openInterest: 0 }));
  nearOnly.set(ts, { ...blk, calls: strip(blk.calls || []), puts: strip(blk.puts || []) });
}
let nearThrew = null;
let nearBundle = null;
try {
  nearBundle = assemble(rec.sym, { meta, chains: nearOnly, chart }, rec.today);
} catch (e) {
  nearThrew = String(e.message || e);
}
check("仅近端降级：不整体报错", nearThrew === null, `threw=${nearThrew}`);
if (nearBundle) {
  check("仅近端降级：短窗口标不可用",
    nearBundle.short.oi_available === false,
    `short.oi_available=${nearBundle.short.oi_available} swing.oi_available=${nearBundle.swing.oi_available}`);
  check("仅近端降级：波段窗口仍可用",
    nearBundle.swing.oi_available === true && nearBundle.swing.floor_main.oi > 0,
    `swing floor=${nearBundle.swing.floor_main.strike} oi=${nearBundle.swing.floor_main.oi}`);
}

// 8. 两个窗口都降级 → 不报错，两窗口都标不可用，顶层 oi_degraded=true
const bothBad = new Map();
for (const [ts, blk] of chains) {
  const strip = (rows) => rows.map((r) => ({ ...r, openInterest: 0 }));
  bothBad.set(ts, { ...blk, calls: strip(blk.calls || []), puts: strip(blk.puts || []) });
}
let bothThrew = null;
let bothBundle = null;
try {
  bothBundle = assemble(rec.sym, { meta, chains: bothBad, chart }, rec.today);
} catch (e) {
  bothThrew = String(e.message || e);
}
check("两窗口都降级：不报错", bothThrew === null, `threw=${bothThrew}`);
if (bothBundle) {
  check("两窗口都降级：顶层 oi_degraded",
    bothBundle.oi_degraded === true &&
    bothBundle.short.oi_available === false &&
    bothBundle.swing.oi_available === false,
    `oi_degraded=${bothBundle.oi_degraded} short=${bothBundle.short.oi_available} swing=${bothBundle.swing.oi_available}`);
}

// 9. 线上实测场景：全链仍有尾部废单，但核心带内 OI 全 0 → 窗口必须标不可用
const tailOnly = new Map();
const spotForTest = healthy.spot;
for (const [ts, blk] of chains) {
  const strip = (rows) => rows.map((r) => {
    const rel = Math.abs(Number(r.strike || 0) / spotForTest - 1);
    // 核心带 ±22% 之外保留原 OI，之内清零
    return rel > 0.22 ? r : { ...r, openInterest: 0 };
  });
  tailOnly.set(ts, { ...blk, calls: strip(blk.calls || []), puts: strip(blk.puts || []) });
}
let tailThrew = null;
let tailBundle = null;
try {
  tailBundle = assemble(rec.sym, { meta, chains: tailOnly, chart }, rec.today);
} catch (e) {
  tailThrew = String(e.message || e);
}
check("仅尾部有 OI：两窗口必须标不可用",
  tailBundle !== null &&
  tailBundle.short.oi_available === false &&
  tailBundle.swing.oi_available === false &&
  tailBundle.oi_degraded === true,
  `threw=${tailThrew} short=${tailBundle?.short.oi_available} swing=${tailBundle?.swing.oi_available} oi_degraded=${tailBundle?.oi_degraded}`);

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
