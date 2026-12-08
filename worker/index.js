// 正式 Worker：/api/options?symbol=NVDA → 返回与本地脚本同结构的单标的分析结果。
// 前端（GitHub Pages）只调这个接口，Yahoo 的 cookie/crumb 与 CORS 限制都留在服务端。
import { buildTickerBundle } from "./analyze.js";

const PROD_ORIGIN = "https://decolo.github.io";

// 允许正式站点与本地调试（任意端口）
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (origin === PROD_ORIGIN) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

const SYMBOL_RE = /^[A-Z.\-]{1,10}$/;

// 美东时间是否在常规交易时段（周一至周五 9:30–16:00）
function isMarketHours() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const wd = get("weekday");
  if (wd === "Sat" || wd === "Sun") return false;
  const mins = Number(get("hour")) * 60 + Number(get("minute"));
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

function nyDateString() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function corsHeaders(origin) {
  const allow = isAllowedOrigin(origin) ? origin : PROD_ORIGIN;
  return {
    "access-control-allow-origin": allow,
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-expose-headers": "x-cache, x-ttl, x-ms",
    vary: "Origin",
  };
}

function json(body, status, origin, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...corsHeaders(origin),
      ...extra,
    },
  });
}

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get("Origin") || "";
    const url = new URL(req.url);

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (req.method !== "GET") {
      return json({ error: "method not allowed" }, 405, origin);
    }
    if (url.pathname !== "/api/options") {
      return json({ error: "not found" }, 404, origin);
    }

    const sym = (url.searchParams.get("symbol") || "").toUpperCase();
    if (!SYMBOL_RE.test(sym)) {
      return json({ error: "bad symbol" }, 400, origin);
    }

    const ttl = isMarketHours() ? 60 : 600;
    // v=2：旧版本把上游降级（OI 全 0）的结果也缓存过，改版本号让它们立即失效
    const cacheKey = new Request(`https://cache.local/api/options?symbol=${sym}&v=2`);
    const cache = caches.default;

    const hit = await cache.match(cacheKey);
    if (hit) {
      const body = await hit.text();
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          ...corsHeaders(origin),
          "x-cache": "HIT",
          "x-ttl": String(ttl),
        },
      });
    }

    const started = Date.now();
    try {
      const ticker = await buildTickerBundle(sym, nyDateString());
      const payload = {
        generated_at: new Date().toISOString(),
        ttl_seconds: ttl,
        ticker,
      };
      const res = json(payload, 200, origin, {
        "cache-control": `public, max-age=${ttl}`,
        "x-cache": "MISS",
        "x-ttl": String(ttl),
        "x-ms": String(Date.now() - started),
      });
      ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (e) {
      const msg = String((e && e.message) || e);
      const noData = msg.startsWith("no options data");
      const degraded = msg.startsWith("degraded options data");
      const rateLimited = msg.startsWith("rate limited by Yahoo");
      return json(
        {
          error: noData
            ? `该代码没有可用的期权数据：${sym}`
            : degraded
            ? `上游期权数据暂不可用（Yahoo 未提供未平仓量 OI，常见于美股深夜时段）：${sym}，请稍后再试`
            : rateLimited
            ? `上游 Yahoo 暂时限流，请稍后再试：${sym}`
            : msg,
          symbol: sym,
          degraded,
        },
        noData ? 404 : degraded ? 503 : rateLimited ? 429 : 502,
        origin,
        { "x-ms": String(Date.now() - started), "cache-control": "no-store" }
      );
    }
  },
};
