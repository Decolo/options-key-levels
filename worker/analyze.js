// options_key_levels.py 的 JS 移植版：分析逻辑与 Python 逐行对应，
// 供 Cloudflare Worker 使用。所有取数通过注入的 fetch 完成，方便本地与线上共用。

export const TICKER_LABELS = {
  SPY: "标普500大盘",
  QQQ: "纳指100科技",
  NVDA: "英伟达",
  SOXL: "3倍做多半导体",
  IGV: "北美软件ETF",
  MU: "美光科技",
  AMAT: "应用材料",
  TSLA: "特斯拉",
  SMH: "半导体ETF",
  IWM: "罗素2000小盘",
};

// 核心观察带宽 (短线 1-2周, 波段 1-2月)
export const BAND_CONFIG = {
  SPY: [0.06, 0.1],
  QQQ: [0.08, 0.12],
  IGV: [0.1, 0.16],
  NVDA: [0.14, 0.22],
  SOXL: [0.24, 0.36],
};
const BAND_DEFAULT = [0.12, 0.18];

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";

// ── 数值与格式化 ─────────────────────────────────────────────────────────

// Python round() 是银行家舍入（四舍六入五成双），且作用在 double 的精确二进制值上。
// 用 BigInt 做精确有理数运算来复现，避免 32.955 这类值被 JS 浮点乘法误判成"正好一半"。
export function pyRound(x, nd = 0) {
  if (!Number.isFinite(x) || x === 0) return x;
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setFloat64(0, x);
  const hi = dv.getUint32(0);
  const lo = dv.getUint32(4);
  const sign = hi >>> 31 ? -1 : 1;
  let exp = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  if (exp === 0) {
    exp = -1022;
  } else {
    mant |= 1n << 52n;
    exp -= 1075;
  }
  // |x| = mant * 2^exp，要求 round(|x| * 10^nd)，四舍六入五成双
  const scale = 10n ** BigInt(nd);
  let num = mant * scale;
  let den = 1n;
  if (exp >= 0) num <<= BigInt(exp);
  else den = 1n << BigInt(-exp);
  const q = num / den;
  const r = num % den;
  const twice = r * 2n;
  let res;
  if (twice > den) res = q + 1n;
  else if (twice < den) res = q;
  else res = q % 2n === 0n ? q : q + 1n;
  return (sign * Number(res)) / Number(scale);
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return 0;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

export function fmtStrike(k) {
  return Math.abs(k - Math.round(k)) < 1e-6 ? `$${Math.round(k)}` : `$${k.toFixed(1)}`;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function utcDateOf(ts) {
  const d = new Date(ts * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() };
}

function dayNum(y, m, d) {
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return { y, m, d };
}

// ── IV 清洗 ──────────────────────────────────────────────────────────────

// 只用有真实报价（bid/ask > 0）的行。Yahoo 在无报价时给的 impliedVolatility 是占位值
// （实测 1e-05 与 0.500005），混进去会让所有标的算出同一个假 IV。
export function cleanAtmIv(optBlock, spot) {
  const all = [...(optBlock.calls || []), ...(optBlock.puts || [])];
  const rows = all.filter((r) => Number(r.bid || 0) > 0 || Number(r.ask || 0) > 0);
  let candidates = [];
  for (const row of rows) {
    const strike = Number(row.strike || 0);
    const iv = Number(row.impliedVolatility || 0);
    const oi = Math.trunc(Number(row.openInterest || 0));
    const lastP = Number(row.lastPrice || 0);
    if (strike <= 0 || iv <= 0.02 || iv >= 4.0) continue;
    if (
      !row.inTheMoney &&
      Math.abs(strike - spot) / spot <= 0.06 &&
      (oi >= 10 || lastP > 0.05)
    ) {
      candidates.push(iv);
    }
  }
  if (!candidates.length) {
    for (const row of rows) {
      const strike = Number(row.strike || 0);
      const iv = Number(row.impliedVolatility || 0);
      if (strike > 0 && Math.abs(strike - spot) / spot <= 0.1 && iv > 0.02 && iv < 4.0) {
        candidates.push(iv);
      }
    }
  }
  // 无可用报价 → null（不可用），不要回退成一个编造的默认值
  return candidates.length ? pyRound(median(candidates) * 100, 1) : null;
}

// 单个到期日链的数据质量：OI 是否真的存在、有多少行带真实报价
export function chainQuality(optBlock) {
  const rows = [...((optBlock && optBlock.calls) || []), ...((optBlock && optBlock.puts) || [])];
  let oi = 0;
  let quoted = 0;
  for (const r of rows) {
    oi += Math.trunc(Number(r.openInterest || 0));
    if (Number(r.bid || 0) > 0 || Number(r.ask || 0) > 0) quoted++;
  }
  return { rows: rows.length, oi, quoted };
}

// ── 到期日挑选 ───────────────────────────────────────────────────────────

// expDates: [{ts, y, m, d, wd, dte}]
export function pickExpiriesForWindow(expDates, minDte, maxDte) {
  let inWin = expDates.filter((e) => e.dte >= minDte && e.dte <= maxDte);
  if (inWin.length > 3) {
    const fridays = inWin.filter((e) => e.wd === 5);
    if (fridays.length >= 2) inWin = fridays;
  }
  if (inWin.length > 3) {
    const monthly = inWin.filter((e) => e.d >= 15 && e.d <= 21);
    const monthlyTs = new Set(monthly.map((e) => e.ts));
    const others = inWin.filter((e) => !monthlyTs.has(e.ts));
    const take = Math.max(0, 3 - monthly.length);
    inWin = [...monthly, ...others.slice(0, take)].slice(0, 3).sort((a, b) => a.dte - b.dte);
  }
  if (!inWin.length) {
    const mid = (minDte + maxDte) / 2;
    inWin = [...expDates].sort((a, b) => Math.abs(a.dte - mid) - Math.abs(b.dte - mid)).slice(0, 2);
  }
  return inWin;
}

// ── 单周期分析 ───────────────────────────────────────────────────────────

// strikesMap: Map<strike, {c_oi, p_oi, c_vol, p_vol}>
export function analyzeHorizon(strikesMap, spot, bandPct, expLabels) {
  const lo = spot * (1 - bandPct);
  const hi = spot * (1 + bandPct);

  let inBand = new Map();
  for (const [k, v] of strikesMap) if (k >= lo && k <= hi) inBand.set(k, v);
  if (inBand.size < 5) {
    const arr = [...strikesMap.entries()]
      .sort((a, b) => Math.abs(a[0] - spot) - Math.abs(b[0] - spot))
      .slice(0, 12);
    inBand = new Map(arr);
  }

  const byOiDesc = (a, b) => b[1] - a[1];
  const toUp = ([k, v]) => [k, v.c_oi, v.c_vol];
  const toDn = ([k, v]) => [k, v.p_oi, v.p_vol];

  let up = [...inBand.entries()].filter(([k]) => k >= spot * 1.005).map(toUp).sort(byOiDesc);
  if (!up.length) {
    up = [...inBand.entries()].filter(([k]) => k >= spot).map(toUp).sort(byOiDesc);
  }
  let dn = [...inBand.entries()].filter(([k]) => k <= spot * 0.995).map(toDn).sort(byOiDesc);
  if (!dn.length) {
    dn = [...inBand.entries()].filter(([k]) => k <= spot).map(toDn).sort(byOiDesc);
  }

  const ceilMain = up.length ? up[0] : [pyRound(spot * 1.05, 1), 0, 0];
  const floorMain = dn.length ? dn[0] : [pyRound(spot * 0.95, 1), 0, 0];

  const nearest = (arr) => arr.reduce((m, x) => (Math.abs(x[0] - spot) < Math.abs(m[0] - spot) ? x : m), arr[0]);
  const topUp3 = up.length ? up.slice(0, 3) : [ceilMain];
  const ceilNear = nearest(topUp3);
  const topDn3 = dn.length ? dn.slice(0, 3) : [floorMain];
  const floorNear = nearest(topDn3);

  let fullC = 0, fullP = 0, coreC = 0, coreP = 0;
  for (const v of strikesMap.values()) { fullC += v.c_oi; fullP += v.p_oi; }
  for (const v of inBand.values()) { coreC += v.c_oi; coreP += v.p_oi; }
  const fullPc = pyRound(fullP / Math.max(1, fullC), 2);
  const corePc = pyRound(coreP / Math.max(1, coreC), 2);

  // 最多 15 个代表行权价
  const mustKeep = new Set([ceilMain[0], floorMain[0], ceilNear[0], floorNear[0]]);
  const nearestSpotK = [...inBand.keys()].reduce((m, k) => (Math.abs(k - spot) < Math.abs(m - spot) ? k : m));
  mustKeep.add(nearestSpotK);

  const rankedByTotal = [...inBand.keys()].sort(
    (a, b) => inBand.get(b).c_oi + inBand.get(b).p_oi - (inBand.get(a).c_oi + inBand.get(a).p_oi)
  );
  const selected = new Set(mustKeep);
  for (const k of rankedByTotal) {
    if (selected.size >= 15) break;
    selected.add(k);
  }
  const sortedK = [...selected].sort((a, b) => a - b);

  const strikeBars = [];
  for (const k of sortedK) {
    const v = inBand.get(k);
    let tag = "";
    if (k === ceilMain[0]) tag = " ★最大阻力";
    else if (k === ceilNear[0] && ceilNear[0] !== ceilMain[0]) tag = " ↑近端阻力";
    if (k === floorMain[0]) tag = tag ? tag + "/支撑" : " ★最大支撑";
    else if (k === floorNear[0] && floorNear[0] !== floorMain[0] && !tag) tag = " ↓近端支撑";
    if (k === nearestSpotK && !tag) tag = " ●现价附近";

    const totOi = v.c_oi + v.p_oi;
    const totVol = v.c_vol + v.p_vol;
    const freshRatio = pyRound((totVol / Math.max(1, totOi)) * 100, 1);
    strikeBars.push({
      strike: k,
      label: fmtStrike(k) + tag,
      shortLabel: fmtStrike(k),
      c_oi: v.c_oi,
      p_oi: v.p_oi,
      c_vol: v.c_vol,
      p_vol: v.p_vol,
      tot_oi: totOi,
      tot_vol: totVol,
      fresh_pct: freshRatio,
    });
  }

  // 全链 8 档距离区间
  const b1 = pyRound(bandPct * 100);
  const b2 = pyRound(bandPct * 180);
  const h = Math.floor(b1 / 2);
  const zonesDef = [
    [`深度虚值区 (<-${b2}%)`, -9.9, -bandPct * 1.8],
    [`远下区 (-${b2}%~-${b1}%)`, -bandPct * 1.8, -bandPct],
    [`核心下沿 (-${b1}%~-${h}%)`, -bandPct, -bandPct * 0.5],
    [`贴身下方 (-${h}%~现价)`, -bandPct * 0.5, 0.0],
    [`贴身上方 (现价~+${h}%)`, 0.0, bandPct * 0.5],
    [`核心上沿 (+${h}%~+${b1}%)`, bandPct * 0.5, bandPct],
    [`远上区 (+${b1}%~+${b2}%)`, bandPct, bandPct * 1.8],
    [`深度虚值区 (>+${b2}%)`, bandPct * 1.8, 9.9],
  ];
  const zoneBars = [];
  for (const [zname, rLo, rHi] of zonesDef) {
    let zc = 0, zp = 0;
    for (const [k, v] of strikesMap) {
      const rel = (k - spot) / spot;
      if (rel >= rLo && rel < rHi) { zc += v.c_oi; zp += v.p_oi; }
    }
    zoneBars.push({ zone: zname, c_oi: zc, p_oi: zp });
  }

  let gateNote;
  if (fullPc > 1.15 && corePc < 0.85) {
    gateNote =
      `PCR 背离：全链 PCR ${fullPc}（Put/Call 未平仓比）偏高，但现价核心区（±${b1}%）PCR 仅 ${corePc}，Call 占优。` +
      `远端 Put 多为深度虚值的尾部对冲单，不构成近端看空信号。`;
  } else if (fullPc < 0.95 && corePc > 1.25) {
    gateNote =
      `PCR 背离：全链 PCR ${fullPc} 偏低，看似看涨资金占优（多为远端深度虚值 Call）；` +
      `但核心区（±${b1}%）PCR 为 ${corePc}，近端 Put 明显更重。`;
  } else {
    const bias = corePc >= 1.15 ? "Put 占优" : corePc <= 0.85 ? "Call 占优" : "多空均衡";
    gateNote = `全链 PCR ${fullPc}，核心区（±${b1}%）PCR ${corePc}（${bias}），远端与近端方向一致，无明显背离。`;
  }

  const wall = (arr) => ({
    strike: arr[0],
    oi: arr[1],
    vol: arr[2],
    dist_pct: pyRound((arr[0] / spot - 1) * 100, 1),
  });

  // 该窗口的 OI 是否真的存在。判定只看核心观察带（inBand）：
  // 上游降级时尾部深度虚值区可能还残留几百张废单，用全链求和会把窗口误判成可用，
  // 而核心带内 OI 全 0 时算出的支撑/阻力位就是假的。
  const oiAvailable = coreC + coreP > 0;

  return {
    expiries: expLabels,
    band_pct: pyRound(bandPct * 100),
    oi_available: oiAvailable,
    ceil_main: wall(ceilMain),
    ceil_near: wall(ceilNear),
    floor_main: wall(floorMain),
    floor_near: wall(floorNear),
    full_pc: fullPc,
    core_pc: corePc,
    gate_note: gateNote,
    strike_bars: strikeBars,
    zone_bars: zoneBars,
  };
}

// ── 取数与组装 ───────────────────────────────────────────────────────────

let auth = null;

export async function getAuth() {
  if (auth && Date.now() - auth.ts < 30 * 60 * 1000) return auth;
  const r1 = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA }, redirect: "manual" });
  const setCookies = r1.headers.getSetCookie ? r1.headers.getSetCookie() : [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  if (!cookie) throw new Error(`no cookie from fc.yahoo.com (status ${r1.status})`);
  const r2 = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "User-Agent": UA, Cookie: cookie },
  });
  const crumb = (await r2.text()).trim();
  // Yahoo 限流时返回纯文本 "Too Many Requests"（长度 17，不含 <html>），
  // 不拦下就会被当成合法 crumb 拼进 URL，后面所有请求都 401。
  const rateLimited =
    r2.status === 429 || /too many requests/i.test(crumb);
  if (rateLimited) {
    throw new Error(`rate limited by Yahoo (status ${r2.status})`);
  }
  if (!crumb || crumb.length > 40 || crumb.toLowerCase().includes("<html")) {
    throw new Error(`crumb failed (status ${r2.status}): ${crumb.slice(0, 60)}`);
  }
  auth = { cookie, crumb, ts: Date.now() };
  return auth;
}

async function yahooGet(url) {
  const a = await getAuth();
  const r = await fetch(url, { headers: { "User-Agent": UA, Cookie: a.cookie } });
  if (r.status !== 200) throw new Error(`yahoo ${r.status} for ${url.slice(0, 80)}`);
  return r.json();
}

const chainUrl = (sym, crumb, ts) =>
  `https://query2.finance.yahoo.com/v7/finance/options/${sym}` +
  (ts ? `?date=${ts}&` : "?") +
  `crumb=${encodeURIComponent(crumb)}`;

const chartUrl = (sym) =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?interval=1d&range=2mo`;

// 取原始数据：meta（默认最近到期日）、各到期日期权链、日线
export async function fetchRaw(sym) {
  const a = await getAuth();
  const metaRes = await yahooGet(chainUrl(sym, a.crumb));
  const result = metaRes && metaRes.optionChain && metaRes.optionChain.result;
  if (!result || !result.length) throw new Error(`no options data for ${sym}`);
  const meta = result[0];

  const t = parseYmd(new Date().toISOString().slice(0, 10));
  const todayNum = dayNum(t.y, t.m, t.d);
  const expDates = [];
  for (const ts of meta.expirationDates || []) {
    const d = utcDateOf(ts);
    const dte = dayNum(d.y, d.m, d.d) - todayNum;
    if (dte >= 1) expDates.push({ ts, y: d.y, m: d.m, d: d.d, wd: d.wd, dte });
  }
  const plan = planExpiries(expDates);
  const needTs = [...new Set([...plan.wExps, ...plan.mExps, ...plan.termExps].map((e) => e.ts))].sort((a, b) => a - b);

  const chains = new Map();
  if (meta.options && meta.options.length) {
    const firstExp = meta.options[0].expirationDate;
    if (needTs.includes(firstExp)) chains.set(firstExp, meta.options[0]);
  }
  const missing = needTs.filter((ts) => !chains.has(ts));

  const [chart] = await Promise.all([
    yahooGet(chartUrl(sym)),
    ...missing.map(async (ts) => {
      const j = await yahooGet(chainUrl(sym, a.crumb, ts));
      chains.set(ts, j.optionChain.result[0].options[0]);
    }),
  ]);

  return { meta, chains, chart };
}

function planExpiries(expDates) {
  const wExps = pickExpiriesForWindow(expDates, 3, 16);
  const mExps = pickExpiriesForWindow(expDates, 24, 65);
  const termTargets = [5, 12, 30, 45, 95];
  const termExps = [];
  const seenTs = new Set();
  for (const tgt of termTargets) {
    if (!expDates.length) break;
    let best = expDates[0];
    for (const e of expDates) {
      if (Math.abs(e.dte - tgt) < Math.abs(best.dte - tgt)) best = e;
    }
    if (!seenTs.has(best.ts)) {
      seenTs.add(best.ts);
      termExps.push(best);
    }
  }
  termExps.sort((a, b) => a.dte - b.dte);
  return { wExps, mExps, termExps };
}

function mergeStrikes(chains, expList) {
  const merged = new Map();
  for (const e of expList) {
    const opt = chains.get(e.ts);
    if (!opt) continue;
    for (const [side, key] of [["calls", "c"], ["puts", "p"]]) {
      for (const row of opt[side] || []) {
        const k = Number(row.strike);
        if (!merged.has(k)) merged.set(k, { c_oi: 0, p_oi: 0, c_vol: 0, p_vol: 0 });
        const item = merged.get(k);
        item[`${key}_oi`] += Math.trunc(Number(row.openInterest || 0));
        item[`${key}_vol`] += Math.trunc(Number(row.volume || 0));
      }
    }
  }
  return merged;
}

function parseHistory(chart) {
  const res = chart.chart.result[0];
  const tsList = res.timestamp || [];
  const closes = (res.indicators.quote[0] || {}).close || [];
  const pts = [];
  for (let i = 0; i < tsList.length; i++) {
    const c = closes[i];
    if (c === null || c === undefined) continue;
    const d = utcDateOf(tsList[i]);
    pts.push({ date: `${pad2(d.m)}-${pad2(d.d)}`, close: pyRound(Number(c), 2) });
  }
  return pts.slice(-30);
}

// raw: { meta, chains: Map<ts, optBlock>, chart }  today: 'YYYY-MM-DD'
export function assemble(sym, raw, today) {
  const { meta, chains, chart } = raw;
  const t = parseYmd(today);
  const todayNum = dayNum(t.y, t.m, t.d);

  const quote = meta.quote;
  const spot = Number(quote.regularMarketPrice || quote.postMarketPrice || 0);
  const prevClose = Number(quote.regularMarketPreviousClose || spot);
  const chgPct = prevClose ? pyRound((spot / prevClose - 1) * 100, 2) : 0.0;

  const expDates = [];
  for (const ts of meta.expirationDates || []) {
    const d = utcDateOf(ts);
    const dte = dayNum(d.y, d.m, d.d) - todayNum;
    if (dte >= 1) expDates.push({ ts, y: d.y, m: d.m, d: d.d, wd: d.wd, dte });
  }
  const { wExps, mExps, termExps } = planExpiries(expDates);

  const [bw, bm] = BAND_CONFIG[sym] || BAND_DEFAULT;
  const labelOf = (e) => `${pad2(e.m)}/${pad2(e.d)}(${e.dte}天)`;

  // 数据质量闸门：上游在部分时段（美股深夜 PREPRE）返回的链没有 OI、也没有报价，
  // 这时算出的支撑/阻力位与 IV 都是假的。宁可报错，也不输出误导性价位。
  // 逐窗口判定：Yahoo 是按到期日链降级的，近端链可能全 0 而远端链正常。
  const oiOf = (exps) => exps.reduce((s, e) => s + chainQuality(chains.get(e.ts)).oi, 0);
  if (oiOf(wExps) === 0 && oiOf(mExps) === 0) {
    throw new Error(`degraded options data for ${sym}`);
  }
  // 窗口内只有尾部废单、核心带全 0 时，同样拒绝：此时没有任何可用价位
  const probe = (exps, band) => {
    const merged = mergeStrikes(chains, exps);
    let s = 0;
    for (const [k, v] of merged) {
      if (k >= spot * (1 - band) && k <= spot * (1 + band)) s += v.c_oi + v.p_oi;
    }
    return s;
  };
  const [bw0, bm0] = BAND_CONFIG[sym] || BAND_DEFAULT;
  if (probe(wExps, bw0) === 0 && probe(mExps, bm0) === 0) {
    throw new Error(`degraded options data for ${sym}`);
  }

  const shortData = analyzeHorizon(mergeStrikes(chains, wExps), spot, bw, wExps.map(labelOf));
  const swingData = analyzeHorizon(mergeStrikes(chains, mExps), spot, bm, mExps.map(labelOf));

  const termCurve = termExps.map((e) => ({
    label: `${pad2(e.m)}/${pad2(e.d)}\n(${e.dte}天)`,
    dte: e.dte,
    iv: cleanAtmIv(chains.get(e.ts), spot),
  }));

  // 报价缺失时 IV 为 null：标记不可用，不回退成编造的默认值
  const ivAvailable = termCurve.length > 0 && termCurve.every((p) => p.iv !== null);
  const frontIv = termCurve.length ? termCurve[0].iv : null;
  const backIv = termCurve.length >= 2 ? termCurve[termCurve.length - 1].iv : frontIv;
  const isInverted = ivAvailable && pyRound(frontIv - backIv, 1) > 2.5;

  let regime;
  if (!ivAvailable) {
    regime = { tag: "⚪ IV 暂不可用（上游未提供期权报价）：仅按 OI 支撑位/阻力位观察", tone: "amber" };
  } else if (isInverted && shortData.core_pc >= 1.2) {
    regime = { tag: "🔴 IV 倒挂 + 核心区 PCR 偏高：近端波动预期高，下方支撑易破", tone: "red" };
  } else if (isInverted) {
    regime = { tag: "🟠 IV 倒挂：近端波动预期放大，关键价位阻滞力下降", tone: "amber" };
  } else if (shortData.core_pc >= 1.35) {
    regime = { tag: "🟡 核心区 PCR 偏高：近端 Put 厚，下方有支撑但情绪偏谨慎", tone: "amber" };
  } else if (shortData.core_pc <= 0.8) {
    regime = { tag: "🔵 核心区 PCR 偏低：Call 占优，留意上方阻力突破", tone: "blue" };
  } else {
    regime = { tag: "🟢 期限结构正常 + 多空均衡：按支撑位/阻力位区间观察", tone: "green" };
  }

  return {
    symbol: sym,
    name: TICKER_LABELS[sym] || sym,
    spot: pyRound(spot, 2),
    chg_pct: chgPct,
    front_iv: frontIv,
    back_iv: backIv,
    iv_inverted: isInverted,
    iv_available: ivAvailable,
    regime,
    short: shortData,
    swing: swingData,
    term_curve: termCurve,
    history: parseHistory(chart),
  };
}

// 线上入口：自己取数再组装
export async function buildTickerBundle(sym, today) {
  return assemble(sym, await fetchRaw(sym), today);
}
