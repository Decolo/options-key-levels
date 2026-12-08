// T0 探路 Worker：只做一件事——带 cookie+crumb 透传 Yahoo 期权链，用来验证
// Cloudflare 出口 IP 会不会被 Yahoo 拦（429）。
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";

let auth = null; // { cookie, crumb, ts } —— isolate 内内存缓存

async function getAuth() {
  if (auth && Date.now() - auth.ts < 30 * 60 * 1000) return auth;

  const r1 = await fetch("https://fc.yahoo.com/", {
    headers: { "User-Agent": UA },
    redirect: "manual",
  });
  const setCookies = r1.headers.getSetCookie ? r1.headers.getSetCookie() : [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  if (!cookie) throw new Error(`no cookie from fc.yahoo.com (status ${r1.status})`);

  const r2 = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "User-Agent": UA, Cookie: cookie },
  });
  const crumb = (await r2.text()).trim();
  if (!crumb || crumb.length > 40 || crumb.toLowerCase().includes("<html")) {
    throw new Error(`crumb failed (status ${r2.status}): ${crumb.slice(0, 60)}`);
  }

  auth = { cookie, crumb, ts: Date.now() };
  return auth;
}

export default {
  async fetch(req) {
    const url = new URL(req.url);
    const sym = (url.searchParams.get("symbol") || "NVDA").toUpperCase();
    if (!/^[A-Z.\-]{1,10}$/.test(sym)) {
      return new Response(JSON.stringify({ error: "bad symbol" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }

    const started = Date.now();
    try {
      const a = await getAuth();
      const upstream = `https://query2.finance.yahoo.com/v7/finance/options/${sym}?crumb=${encodeURIComponent(a.crumb)}`;
      const r = await fetch(upstream, { headers: { "User-Agent": UA, Cookie: a.cookie } });
      const body = await r.text();
      return new Response(body, {
        status: r.status === 200 ? 200 : 502,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "access-control-allow-origin": "*",
          "x-upstream-status": String(r.status),
          "x-ms": String(Date.now() - started),
          "x-colo": (req.cf && req.cf.colo) || "local",
        },
      });
    } catch (e) {
      return new Response(JSON.stringify({ error: String((e && e.message) || e) }), {
        status: 502,
        headers: {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
          "x-ms": String(Date.now() - started),
        },
      });
    }
  },
};
