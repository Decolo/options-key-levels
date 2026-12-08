const API = "https://options-key-levels-api.caicheng-fe-dev.workers.dev/api/options";
const DEFAULT_WATCH = ["SPY", "QQQ", "NVDA", "SOXL", "IGV"];
let TICKER = null;
let curHorizon = "short"; // "short" | "swing"
let wallMode = "core";    // "core" | "zones"
let watch = loadWatch();

const c1 = echarts.init(document.getElementById('chart1'));
const c2 = echarts.init(document.getElementById('chart2'));
const c3 = echarts.init(document.getElementById('chart3'));
const c4 = echarts.init(document.getElementById('chart4'));

function fmtPrice(v) {
  return '$' + (Math.abs(v - Math.round(v)) < 1e-4 ? Math.round(v) : v.toFixed(2));
}
function fmtWan(n) {
  return n >= 10000 ? (n / 10000).toFixed(1) + '万张' : n.toLocaleString() + '张';
}

document.querySelectorAll('#horizonSwitch .h-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#horizonSwitch .h-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    curHorizon = btn.dataset.h;
    renderAll();
  });
});

document.querySelectorAll('#wallModeSeg button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#wallModeSeg button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    wallMode = btn.dataset.m;
    renderChart1(TICKER, TICKER[curHorizon]);
  });
});

function renderKPIs(t, h) {
  const chgCls = t.chg_pct >= 0 ? 'up' : 'dn';
  const chgTxt = (t.chg_pct >= 0 ? '+' : '') + t.chg_pct.toFixed(2) + '%';
  const oiOff = h.oi_available === false;
  const nearFloorNote = oiOff ? 'OI 暂不可用'
    : h.floor_near.strike !== h.floor_main.strike
    ? `近端支撑：${fmtPrice(h.floor_near.strike)} (${h.floor_near.dist_pct}%) · 最大 OI ${fmtWan(h.floor_main.oi)}`
    : `最大 OI ${fmtWan(h.floor_main.oi)}`;
  const nearCeilNote = oiOff ? 'OI 暂不可用'
    : h.ceil_near.strike !== h.ceil_main.strike
    ? `近端阻力：${fmtPrice(h.ceil_near.strike)} (+${h.ceil_near.dist_pct}%) · 最大 OI ${fmtWan(h.ceil_main.oi)}`
    : `最大 OI ${fmtWan(h.ceil_main.oi)}`;

  document.getElementById('kpiStrip').innerHTML = `
    <div class="kpi spot">
      <div class="kpi-label">${t.symbol} 当前最新价 (${t.name})</div>
      <div class="kpi-val">$${t.spot.toFixed(2)} <span class="${chgCls}" style="font-size:14px">${chgTxt}</span></div>
      <div class="kpi-sub">覆盖到期日：${h.expiries.join(' + ')}</div>
    </div>
    <div class="kpi floor">
      <div class="kpi-label">🟢 下方支撑位（Put OI 最大行权价）</div>
      <div class="kpi-val" style="color:${oiOff ? '#94a3b8' : '#059669'}">${oiOff ? '暂不可用' : `${fmtPrice(h.floor_main.strike)} <span style="font-size:14px">(${h.floor_main.dist_pct}%)</span>`}</div>
      <div class="kpi-sub">${nearFloorNote}</div>
    </div>
    <div class="kpi ceil">
      <div class="kpi-label">🔴 上方阻力位（Call OI 最大行权价）</div>
      <div class="kpi-val" style="color:${oiOff ? '#94a3b8' : '#dc2626'}">${oiOff ? '暂不可用' : `${fmtPrice(h.ceil_main.strike)} <span style="font-size:14px">(+${h.ceil_main.dist_pct}%)</span>`}</div>
      <div class="kpi-sub">${nearCeilNote}</div>
    </div>
    <div class="kpi state">
      <div class="kpi-label">🧭 盘面状态（${t.iv_available === false ? 'IV 暂不可用' : `近端 IV ${t.front_iv}% · 远端 IV ${t.back_iv}%`}）</div>
      <div class="kpi-val" style="font-size:16.5px; line-height:1.35; margin-top:3px">${t.regime.tag}</div>
      <div class="kpi-sub">${oiOff ? '该周期 PCR 暂不可用（无 OI）' : `核心区 PCR（Put/Call 未平仓比）：<b>${h.core_pc}</b>（全链 ${h.full_pc}）`}</div>
    </div>
  `;

  if (t.oi_degraded) {
    // 顶层降级横幅：说明哪些可用、哪些不可用、什么时候恢复
    document.getElementById('degradedBar').style.display = 'block';
    document.getElementById('degradedBar').innerHTML =
      `<b>⚠️ 期权 OI 与报价暂不可用</b>（上游 Yahoo 在美股深夜时段不提供，此时美东时间约 20:00–04:00）。` +
      `<b>仍可用：</b>现价、涨跌幅、近 30 日走势、各行权价当日成交量。` +
      `<b>不可用：</b>支撑位/阻力位、PCR、IV 期限结构。` +
      `美股开盘（北京时间 22:30）后自动恢复。`;
  } else {
    document.getElementById('degradedBar').style.display = 'none';
  }

  const hzLabel = curHorizon === 'short' ? '短线账户（未来1-2周）' : '波段账户（未来1-2个月）';
  if (h.oi_available === false) {
    // 该窗口 OI 缺失：价位是假的，不给结论，只说明原因
    document.getElementById('playbookBar').innerHTML =
      `<b>⚠️ ${t.symbol} · ${hzLabel}暂不可用：</b>上游当前未提供该到期区间的未平仓量 OI（常见于美股深夜时段），` +
      `此时算出的支撑位/阻力位没有依据，不要据此交易。可切换到另一个周期查看。`;
    return;
  }
  document.getElementById('playbookBar').innerHTML =
    `<b>📋 ${t.symbol} · ${hzLabel}结论：</b>现价 <b>$${t.spot.toFixed(2)}</b> 位于支撑位 <b>${fmtPrice(h.floor_main.strike)}</b> 与阻力位 <b>${fmtPrice(h.ceil_main.strike)}</b> 之间。` +
    `缩量回踩 <b>${h.floor_near.strike !== h.floor_main.strike ? fmtPrice(h.floor_near.strike) + '~' + fmtPrice(h.floor_main.strike) : fmtPrice(h.floor_main.strike)}</b> 观察支撑有效；反弹靠近 <b>${h.ceil_near.strike !== h.ceil_main.strike ? fmtPrice(h.ceil_near.strike) + '~' + fmtPrice(h.ceil_main.strike) : fmtPrice(h.ceil_main.strike)}</b> 留意阻力。` +
    `放量收在 <b>${fmtPrice(h.ceil_main.strike)}</b> 上方或跌破 <b>${fmtPrice(h.floor_main.strike)}</b>，原价位失效，做市商对冲盘转为顺向加速。`;
}

function pcrOf(c, p) { return c > 0 ? p / c : (p > 0 ? 99.9 : 0); }
function pcrText(v) { return v >= 99 ? '∞' : v.toFixed(2); }
function pcrKey(v) { return v >= 1.2 ? 'pcrHi' : (v <= 0.85 ? 'pcrLo' : 'pcrMid'); }
const PCR_RICH = {
  pcrHi:  { color: '#dc2626', fontWeight: 700, fontSize: 11, padding: [0, 0, 0, 8] },
  pcrLo:  { color: '#2563eb', fontWeight: 700, fontSize: 11, padding: [0, 0, 0, 8] },
  pcrMid: { color: '#64748b', fontWeight: 600, fontSize: 11, padding: [0, 0, 0, 8] }
};

function renderChart1(t, h) {
  const gb = document.getElementById('glossBand');
  if (gb) gb.textContent = `短线 ±${t.short.band_pct}%、波段 ±${t.swing.band_pct}%`;
  document.getElementById('src1').textContent =
    `统计周期：${h.expiries.join(' + ')} · 核心观察带：现价 ±${h.band_pct}% · 行价右侧 PCR = 该价位 Put OI ÷ Call OI（红 >1.2 防守重 / 蓝 <0.85 追涨重 / 灰 均衡）`;

  if (h.oi_available === false) {
    // 该窗口无 OI：OI 柱子全 0、PCR 无意义，但成交量是真的，改画 Call/Put 成交量分布
    document.getElementById('src1').textContent =
      `统计周期：${h.expiries.join(' + ')} · 核心观察带：现价 ±${h.band_pct}% · OI 暂不可用，图上为当日成交量分布`;
    document.getElementById('exp1').innerHTML =
      `<b>读法（仅成交量）：</b>上游当前未提供该到期区间的未平仓量 OI（美股深夜时段），支撑位/阻力位算不出来。` +
      `图中是各行权价的<b>当日成交量</b>（真实数据）：Call 成交集中在现价上方、Put 成交集中在现价下方，说明当日博弈重心在哪里。`;
    const labels1 = h.strike_bars.map(r => r.shortLabel);
    const cVol = h.strike_bars.map(r => +(r.c_vol / 10000).toFixed(2));
    const pVol = h.strike_bars.map(r => +(r.p_vol / 10000).toFixed(2));
    c1.setOption({
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const r = h.strike_bars[params[0].dataIndex];
          return `${r.shortLabel}<br/>Call 成交：${fmtWan(r.c_vol)}<br/>Put 成交：${fmtWan(r.p_vol)}`;
        }
      },
      legend: { data: ['Call 成交量', 'Put 成交量'], top: 0, itemWidth: 12, textStyle: { fontSize: 12 } },
      grid: { left: 90, right: 24, top: 32, bottom: 38 },
      xAxis: { type: 'value', name: '当日成交量（万张）', nameLocation: 'middle', nameGap: 24, splitLine: { lineStyle: { type: 'dashed' } } },
      yAxis: { type: 'category', data: labels1, axisLabel: { fontSize: 11.5, fontWeight: 600 } },
      series: [
        { name: 'Call 成交量', type: 'bar', data: cVol, itemStyle: { color: '#2563eb', borderRadius: [0,4,4,0] } },
        { name: 'Put 成交量', type: 'bar', data: pVol, itemStyle: { color: '#10b981', borderRadius: [0,4,4,0] } }
      ]
    }, true);
    return;
  }

  document.getElementById('exp1').innerHTML =
    `<b>读法：</b>${h.gate_note}<br/>每个行权价右侧的 PCR 是它自己的 Put/Call 比：红色表示该价位防守单更重，蓝色表示追涨单更重。`;

  if (wallMode === 'core') {
    const labels = h.strike_bars.map(r => r.label);
    const calls = h.strike_bars.map(r => +(r.c_oi / 10000).toFixed(2));
    const puts  = h.strike_bars.map(r => +(r.p_oi / 10000).toFixed(2));
    c1.setOption({
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const r = h.strike_bars[params[0].dataIndex];
          const v = pcrOf(r.c_oi, r.p_oi);
          return `${r.label}<br/>Call OI：${fmtWan(r.c_oi)}<br/>Put OI：${fmtWan(r.p_oi)}<br/>PCR（Put/Call）：<b>${pcrText(v)}</b>`;
        }
      },
      legend: { data: ['Call OI（看涨期权 · 上方阻力）', 'Put OI（看跌期权 · 下方支撑）'], top: 0, itemWidth: 12, textStyle: { fontSize: 12 } },
      grid: { left: 186, right: 24, top: 32, bottom: 38 },
      xAxis: { type: 'value', name: '未平仓量 OI（万张）', nameLocation: 'middle', nameGap: 24, splitLine: { lineStyle: { type: 'dashed' } } },
      yAxis: {
        type: 'category', data: labels,
        axisLabel: {
          fontSize: 11.5, fontWeight: 600,
          formatter: (val, idx) => {
            const r = h.strike_bars[idx];
            const v = pcrOf(r.c_oi, r.p_oi);
            return `{base|${r.label}}{${pcrKey(v)}| PCR ${pcrText(v)}}`;
          },
          rich: Object.assign({ base: { color: '#0f172a', fontWeight: 600, fontSize: 11.5 } }, PCR_RICH)
        }
      },
      series: [
        { name: 'Call OI（看涨期权 · 上方阻力）', type: 'bar', data: calls, itemStyle: { color: '#2563eb', borderRadius: [0,4,4,0] } },
        { name: 'Put OI（看跌期权 · 下方支撑）', type: 'bar', data: puts, itemStyle: { color: '#10b981', borderRadius: [0,4,4,0] } }
      ]
    }, true);
  } else {
    const zLabels = h.zone_bars.map(z => z.zone);
    const calls = h.zone_bars.map(z => +(z.c_oi / 10000).toFixed(2));
    const puts  = h.zone_bars.map(z => +(z.p_oi / 10000).toFixed(2));
    c1.setOption({
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const z = h.zone_bars[params[0].dataIndex];
          const v = pcrOf(z.c_oi, z.p_oi);
          return `${z.zone}<br/>Call OI：${fmtWan(z.c_oi)}<br/>Put OI：${fmtWan(z.p_oi)}<br/>PCR（Put/Call）：<b>${pcrText(v)}</b>`;
        }
      },
      legend: { data: ['Call OI（看涨期权）', 'Put OI（看跌期权）'], top: 0, itemWidth: 12, textStyle: { fontSize: 12 } },
      grid: { left: 215, right: 24, top: 32, bottom: 38 },
      xAxis: { type: 'value', name: '区间 OI 合计（万张）', nameLocation: 'middle', nameGap: 24, splitLine: { lineStyle: { type: 'dashed' } } },
      yAxis: {
        type: 'category', data: zLabels,
        axisLabel: {
          fontSize: 11,
          formatter: (val, idx) => {
            const z = h.zone_bars[idx];
            const v = pcrOf(z.c_oi, z.p_oi);
            return `{base|${z.zone}}{${pcrKey(v)}| PCR ${pcrText(v)}}`;
          },
          rich: Object.assign({ base: { color: '#0f172a', fontWeight: 600, fontSize: 11 } }, PCR_RICH)
        }
      },
      series: [
        { name: 'Call OI（看涨期权）', type: 'bar', data: calls, itemStyle: { color: '#3b82f6', borderRadius: [0,4,4,0] } },
        { name: 'Put OI（看跌期权）', type: 'bar', data: puts, itemStyle: { color: '#059669', borderRadius: [0,4,4,0] } }
      ]
    }, true);
  }
}

function renderChart2(t, h) {
  const dates = t.history.map(p => p.date);
  const closes = t.history.map(p => p.close);
  const oiOff = h.oi_available === false;
  // OI 缺失时不画墙线：价格线本身是真实的，墙线是假的
  const wallVals = oiOff ? [] : [h.ceil_main.strike, h.floor_main.strike, h.ceil_near.strike, h.floor_near.strike];
  const allVals = closes.concat(wallVals);
  const yMin = Math.floor(Math.min(...allVals) * 0.97);
  const yMax = Math.ceil(Math.max(...allVals) * 1.03);

  if (oiOff) {
    document.getElementById('exp2').innerHTML =
      `<b>读法（仅价格）：</b>上游当前未提供该到期区间的 OI，支撑位/阻力位画不出来，图中只有近 30 个交易日收盘价。`;
    c2.setOption({
      tooltip: { trigger: 'axis' },
      grid: { left: 52, right: 92, top: 24, bottom: 38 },
      xAxis: { type: 'category', data: dates, name: '近 30 个交易日', nameLocation: 'middle', nameGap: 24 },
      yAxis: { type: 'value', min: yMin, max: yMax, splitLine: { lineStyle: { type: 'dashed' } } },
      series: [{ name: '收盘价', type: 'line', smooth: true, data: closes,
        lineStyle: { width: 3, color: '#1d4ed8' }, itemStyle: { color: '#1d4ed8' },
        areaStyle: { color: 'rgba(37, 99, 235, 0.06)' } }]
    }, true);
    return;
  }

  const rangePos = Math.round(((t.spot - h.floor_main.strike) / Math.max(0.01, h.ceil_main.strike - h.floor_main.strike)) * 100);
  document.getElementById('exp2').innerHTML =
    `<b>读法：</b>绿虚线 <b>${fmtPrice(h.floor_main.strike)}</b> 为 Put OI 最大行权价（支撑位），红虚线 <b>${fmtPrice(h.ceil_main.strike)}</b> 为 Call OI 最大行权价（阻力位）。` +
    `现价位于该区间自下而上约 <b>${Math.max(0, Math.min(100, rangePos))}%</b> 分位。`;

  const markLines = [
    { yAxis: h.ceil_main.strike, name: '主力阻力', lineStyle: { color: '#dc2626', width: 2, type: 'dashed' }, label: { formatter: '阻力 ' + fmtPrice(h.ceil_main.strike), color: '#dc2626', fontWeight: 'bold' } },
    { yAxis: h.floor_main.strike, name: '主力支撑', lineStyle: { color: '#059669', width: 2, type: 'dashed' }, label: { formatter: '支撑 ' + fmtPrice(h.floor_main.strike), color: '#059669', fontWeight: 'bold' } }
  ];
  if (h.ceil_near.strike !== h.ceil_main.strike) {
    markLines.push({ yAxis: h.ceil_near.strike, lineStyle: { color: '#f87171', width: 1.2, type: 'dotted' }, label: { formatter: '近端阻力 ' + fmtPrice(h.ceil_near.strike), color: '#ef4444' } });
  }
  if (h.floor_near.strike !== h.floor_main.strike) {
    markLines.push({ yAxis: h.floor_near.strike, lineStyle: { color: '#34d399', width: 1.2, type: 'dotted' }, label: { formatter: '近端支撑 ' + fmtPrice(h.floor_near.strike), color: '#10b981' } });
  }

  c2.setOption({
    tooltip: { trigger: 'axis' },
    grid: { left: 52, right: 92, top: 24, bottom: 38 },
    xAxis: { type: 'category', data: dates, name: '近 30 个交易日', nameLocation: 'middle', nameGap: 24 },
    yAxis: { type: 'value', min: yMin, max: yMax, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [{
      name: '收盘价',
      type: 'line',
      smooth: true,
      data: closes,
      lineStyle: { width: 3, color: '#1d4ed8' },
      itemStyle: { color: '#1d4ed8' },
      areaStyle: { color: 'rgba(37, 99, 235, 0.06)' },
      markLine: { silent: true, symbol: 'none', data: markLines },
      markArea: {
        silent: true,
        itemStyle: { color: 'rgba(16, 185, 129, 0.05)' },
        data: [[{ yAxis: h.floor_main.strike }, { yAxis: h.ceil_main.strike }]]
      }
    }]
  }, true);
}

function renderChart3(t, h) {
  const labels = h.strike_bars.map(r => r.shortLabel);
  const oldOi  = h.strike_bars.map(r => +(r.tot_oi / 10000).toFixed(2));
  const newVol = h.strike_bars.map(r => +(r.tot_vol / 10000).toFixed(2));

  let hottest = h.strike_bars[0];
  h.strike_bars.forEach(r => { if (r.tot_vol > hottest.tot_vol) hottest = r; });

  if (h.oi_available === false) {
    // Volume 是真实的，OI 不是：只画 Volume，并说明换手率不可算（OI=0 时比值是天文数字）
    document.getElementById('exp3').innerHTML =
      `<b>读法（仅成交量）：</b>该到期区间当前无 OI 数据，Volume/OI 换手率无法计算。` +
      `图中只有当日成交量 Volume，这是真实数据：成交最活跃的行权价是 <b>${hottest.shortLabel}</b>（当日成交 <b>${fmtWan(hottest.tot_vol)}</b>）。`;
    c3.setOption({
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { data: ['当日成交量 Volume'], top: 0, textStyle: { fontSize: 12 } },
      grid: { left: 54, right: 20, top: 34, bottom: 42 },
      xAxis: { type: 'category', data: labels, name: '核心行权价位', nameLocation: 'middle', nameGap: 26, axisLabel: { interval: 0, rotate: 25, fontSize: 11 } },
      yAxis: { type: 'value', name: '万张', splitLine: { lineStyle: { type: 'dashed' } } },
      series: [
        { name: '当日成交量 Volume', type: 'bar', data: newVol, itemStyle: { color: '#f59e0b', borderRadius: [4,4,0,0] } }
      ]
    }, true);
    return;
  }

  document.getElementById('exp3').innerHTML =
    `<b>读法：</b>最近一个交易日成交最活跃的行权价是 <b>${hottest.shortLabel}</b>（当日成交 <b>${fmtWan(hottest.tot_vol)}</b>，Volume/OI 比 <b>${hottest.fresh_pct}%</b>）。` +
    (hottest.fresh_pct >= 35 ? '该价位当日换手充分，是当前真实的博弈位置。' : '整体以历史 OI 为主，近期新增博弈有限。');

  c3.setOption({
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { data: ['未平仓量 OI（历史存量）', '当日成交量 Volume'], top: 0, textStyle: { fontSize: 12 } },
    grid: { left: 54, right: 20, top: 34, bottom: 42 },
    xAxis: { type: 'category', data: labels, name: '核心行权价位', nameLocation: 'middle', nameGap: 26, axisLabel: { interval: 0, rotate: 25, fontSize: 11 } },
    yAxis: { type: 'value', name: '万张', splitLine: { lineStyle: { type: 'dashed' } } },
    series: [
      { name: '未平仓量 OI（历史存量）', type: 'bar', data: oldOi, itemStyle: { color: '#94a3b8', borderRadius: [4,4,0,0] } },
      { name: '当日成交量 Volume', type: 'bar', data: newVol, itemStyle: { color: '#f59e0b', borderRadius: [4,4,0,0] } }
    ]
  }, true);
}

function renderChart4(t) {
  const xLabels = t.term_curve.map(p => p.label);
  const ivs = t.term_curve.map(p => p.iv);
  const color = t.iv_inverted ? '#dc2626' : '#059669';

  if (t.iv_available === false) {
    document.getElementById('exp4').innerHTML =
      `<b>读法（暂不可用）：</b>上游当前未提供期权报价（bid/ask），隐含波动率 IV 无法计算。` +
      `此时不要用 IV 判断突破概率，只看图1 的 OI 支撑位/阻力位。`;
    c4.setOption({
      tooltip: { trigger: 'axis' },
      grid: { left: 52, right: 24, top: 28, bottom: 46 },
      xAxis: { type: 'category', data: xLabels, name: '到期日（DTE，剩余天数）', nameLocation: 'middle', nameGap: 32, axisLabel: { fontSize: 11 } },
      yAxis: { type: 'value', name: '年化 IV %', scale: true, splitLine: { lineStyle: { type: 'dashed' } } },
      series: [{ name: '隐含波动率 IV', type: 'line', smooth: true, symbolSize: 8, data: ivs,
        lineStyle: { width: 3.5, color: '#94a3b8' }, itemStyle: { color: '#94a3b8' } }]
    }, true);
    return;
  }

  document.getElementById('exp4').innerHTML = t.iv_inverted
    ? `<b>读法（倒挂）：</b>近端 IV（<b>${t.front_iv}%</b>）高于远端 IV（<b>${t.back_iv}%</b>）。市场为近期大幅波动定价，近端小价位易被跳空跨过，以更外层的最大 OI 价位为准。`
    : `<b>读法（正常）：</b>近端 IV（<b>${t.front_iv}%</b>）低于或接近远端 IV（<b>${t.back_iv}%</b>），市场未对近期事件定价，支撑位与阻力位的阻滞作用更可靠。`;

  c4.setOption({
    tooltip: { trigger: 'axis' },
    grid: { left: 52, right: 24, top: 28, bottom: 46 },
    xAxis: { type: 'category', data: xLabels, name: '到期日（DTE，剩余天数）', nameLocation: 'middle', nameGap: 32, axisLabel: { fontSize: 11 } },
    yAxis: { type: 'value', name: '年化 IV %', scale: true, splitLine: { lineStyle: { type: 'dashed' } } },
    series: [{
      name: '隐含波动率 IV',
      type: 'line',
      smooth: true,
      symbolSize: 8,
      data: ivs,
      lineStyle: { width: 3.5, color },
      itemStyle: { color },
      areaStyle: { color: t.iv_inverted ? 'rgba(220,38,38,0.09)' : 'rgba(5,150,105,0.09)' }
    }]
  }, true);
}

function renderAll() {
  if (!TICKER) return;
  const t = TICKER;
  const h = t[curHorizon];
  renderKPIs(t, h);
  renderChart1(t, h);
  renderChart2(t, h);
  renderChart3(t, h);
  renderChart4(t);
  renderWatch();
}

function loadWatch() {
  try {
    const saved = JSON.parse(localStorage.getItem('okl_watch') || 'null');
    if (Array.isArray(saved) && saved.length) return saved;
  } catch (e) {}
  return DEFAULT_WATCH.slice();
}

function saveWatch() {
  try { localStorage.setItem('okl_watch', JSON.stringify(watch)); } catch (e) {}
}

function renderWatch() {
  const wrap = document.getElementById('tickerTabs');
  wrap.innerHTML = watch.map((sym) => {
    const active = TICKER && TICKER.symbol === sym;
    return `<button class="t-btn ${active ? 'active' : ''}" data-sym="${sym}">
      <div class="t-sym"><span>${sym}</span></div>
    </button>`;
  }).join('');
  wrap.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => loadTicker(b.dataset.sym));
  });
}

function setStatus(msg, kind) {
  const el = document.getElementById('statusMsg');
  el.textContent = msg || '';
  el.className = kind || '';
}

async function loadTicker(sym) {
  sym = (sym || '').trim().toUpperCase();
  if (!sym) return;
  if (!/^[A-Z.\-]{1,10}$/.test(sym)) {
    setStatus('代码格式不对，只接受 1-10 位字母', 'err');
    return;
  }
  setStatus(`加载 ${sym} …`, 'busy');
  document.body.classList.add('loading');
  document.body.classList.remove('stale');
  try {
    const res = await fetch(`${API}?symbol=${encodeURIComponent(sym)}`);
    const data = await res.json();
    if (!res.ok || !data.ticker) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    TICKER = data.ticker;
    if (!watch.includes(sym)) {
      watch.unshift(sym);
      watch = watch.slice(0, 12);
      saveWatch();
    }
    const cache = res.headers.get('x-cache') || '-';
    document.getElementById('snapTime').textContent =
      `${new Date(data.generated_at).toLocaleString('zh-CN', { hour12: false })}（缓存 ${data.ttl_seconds}s · ${cache}）`;
    setStatus('', '');
    const u = new URL(location.href);
    u.searchParams.set('symbol', sym);
    history.replaceState(null, '', u);
    renderAll();
  } catch (e) {
    // 加载失败时把上一只标的的图置灰，避免把旧数据误读成当前标的
    document.body.classList.add('stale');
    document.getElementById('snapTime').textContent = `${sym} 加载失败，以下为上一只标的的旧图`;
    setStatus(`加载失败：${e.message}`, 'err');
  } finally {
    document.body.classList.remove('loading');
  }
}

document.getElementById('goBtn').addEventListener('click', () => {
  loadTicker(document.getElementById('symInput').value);
});
document.getElementById('symInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loadTicker(e.target.value);
});

const initial = new URLSearchParams(location.search).get('symbol') || watch[0];
loadTicker(initial);
window.addEventListener('resize', () => { c1.resize(); c2.resize(); c3.resize(); c4.resize(); });
