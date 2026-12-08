#!/usr/bin/env python3
"""从本机 options_key_levels.py 的 HTML_TEMPLATE 抽出静态站：

  site/index.html          页面骨架 + 样式（去掉内联数据与内联 ECharts）
  site/app.js              渲染逻辑（复用原 renderChart1~4）+ 输入框 + 调 Worker
  site/vendor/echarts.min.js

用法: python3 tools/extract_site.py
以后改了 Python 模板的样式或文案，重跑这个脚本即可同步到站点。
"""
import re
import shutil
from pathlib import Path

SRC = Path("/Users/decolo/scripts/options_key_levels.py")
ECHARTS = Path.home() / "hermes-tmp" / "echarts.min.js"
OUT = Path(__file__).resolve().parent.parent / "docs"

WORKER_API = "https://options-key-levels-api.caicheng-fe-dev.workers.dev/api/options"
DEFAULT_WATCH = ["SPY", "QQQ", "NVDA", "SOXL", "IGV"]

src = SRC.read_text(encoding="utf-8")
m = re.search(r'HTML_TEMPLATE = r"""(.*?)\n"""', src, re.S)
if not m:
    raise SystemExit("HTML_TEMPLATE not found")
tpl = m.group(1)

# ── 拆出 JS ──────────────────────────────────────────────────────────────
js_start = tpl.index("<script>\nconst DATA")
js_end = tpl.rindex("</script>") + len("</script>")
js_block = tpl[js_start:js_end]
html = tpl[:js_start] + '<script src="app.js"></script>' + tpl[js_end:]

js = js_block
js = js[len("<script>\n"):-len("</script>")]

# ── JS 改造 ──────────────────────────────────────────────────────────────
js = js.replace(
    "const DATA = __PAYLOAD_JSON__;\nlet curIdx = 0;\nlet curHorizon = 'short'; // 'short' | 'swing'\nlet wallMode = 'core';    // 'core' | 'zones'",
    f"""const API = "{WORKER_API}";
const DEFAULT_WATCH = {DEFAULT_WATCH!r};
let TICKER = null;
let curHorizon = 'short'; // 'short' | 'swing'
let wallMode = 'core';    // 'core' | 'zones'
let watch = loadWatch();""".replace("'", '"'),
)

# 去掉原标的切换 tabs
js = re.sub(r"function renderTabs\(\) \{.*?\n\}\n\n", "", js, flags=re.S)
js = re.sub(r"function selectTicker\(i\) \{.*?\n\}\n\n", "", js, flags=re.S)

js = js.replace("DATA.tickers[curIdx][curHorizon]", "TICKER[curHorizon]")
js = js.replace("DATA.tickers[curIdx]", "TICKER")

# 替换 renderAll 与启动调用
js = re.sub(
    r"function renderAll\(\) \{.*?\n\}\n\nrenderAll\(\);\n",
    """function renderAll() {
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
  if (!/^[A-Z.\\-]{1,10}$/.test(sym)) {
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
""",
    js,
    flags=re.S,
)

# ── HTML 改造 ────────────────────────────────────────────────────────────
html = html.replace(
    '<div class="meta-note">实盘快照更新于：__GENERATED_AT__ · 数据源：Yahoo 期权链实盘存量与成交</div>',
    '<div class="meta-note">数据快照：<span id="snapTime">—</span> · 数据源：Yahoo 期权链（延迟 15 分钟）</div>',
)

html = html.replace(
    '<div class="ticker-tabs" id="tickerTabs"></div>',
    """<div class="sym-row">
      <input id="symInput" type="text" placeholder="输入美股代码，如 AAPL" maxlength="10" autocomplete="off" spellcheck="false" />
      <button id="goBtn">查看</button>
      <span id="statusMsg"></span>
    </div>
    <div class="ticker-tabs" id="tickerTabs"></div>""",
)

html = html.replace(
    """  <div class="footer-cmd">
    随时刷新最新实盘数据：终端运行 <code>/opt/homebrew/bin/python3 ~/scripts/options_key_levels.py</code>
  </div>""",
    """  <div class="footer-cmd">
    数据源：Cloudflare Worker → Yahoo Finance 期权链（报价延迟 15 分钟；OI 为交易所日终结算数据，盘中不更新）
  </div>""",
)

html = html.replace("<script>\n__ECHARTS_INLINE__\n</script>", '<script src="vendor/echarts.min.js"></script>')

extra_css = """
  .sym-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
  .sym-row input {
    width: 190px; padding: 7px 11px; font-size: 14px; font-weight: 600;
    border: 1px solid var(--line); border-radius: 9px; background: #fff; color: var(--ink);
    text-transform: uppercase;
  }
  .sym-row input:focus { outline: 2px solid rgba(37, 99, 235, 0.35); border-color: var(--blue); }
  .sym-row button {
    padding: 7px 16px; font-size: 13px; font-weight: 700; border: none; border-radius: 9px;
    background: var(--ink); color: #fff; cursor: pointer;
  }
  .sym-row button:hover { background: #000; }
  #statusMsg { font-size: 12.5px; color: var(--sub); }
  #statusMsg.err { color: var(--red); font-weight: 600; }
  #statusMsg.busy { color: var(--blue); }
  body.loading .chart-box { opacity: 0.45; transition: opacity 0.15s; }
  /* 加载失败：整页置灰，提示旧图不可当当前数据读 */
  body.stale .chart-box, body.stale .kpi, body.stale #playbookBar { opacity: 0.3; filter: grayscale(1); }
  /* 快捷标签改成紧凑胶囊（原样式是为 5 标的宽卡片设计的） */
  .ticker-tabs { display: flex; flex-wrap: wrap; gap: 8px; }
  .ticker-tabs .t-btn { width: auto; padding: 6px 14px; border-radius: 999px; text-align: center; }
  .ticker-tabs .t-sym { font-size: 13.5px; justify-content: center; }
</style>"""
html = html.replace("</style>", extra_css, 1)

OUT.mkdir(parents=True, exist_ok=True)
(OUT / "vendor").mkdir(exist_ok=True)
(OUT / "index.html").write_text(html, encoding="utf-8")
(OUT / "app.js").write_text(js, encoding="utf-8")

if ECHARTS.exists():
    shutil.copyfile(ECHARTS, OUT / "vendor" / "echarts.min.js")
else:
    print(f"!! 未找到 {ECHARTS}，需要手动放 vendor/echarts.min.js")

leftover = [k for k in ("__PAYLOAD_JSON__", "__ECHARTS_INLINE__", "__GENERATED_AT__", "DATA.tickers", "curIdx") if k in html or k in js]
print(f"index.html {len(html)} chars | app.js {len(js)} chars | leftover placeholders: {leftover or 'none'}")
