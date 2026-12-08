// 本地冒烟：直接调用 Worker 的 fetch handler，验证 cookie+crumb 流程能跑通。
// 用法：NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7890 node test-local.mjs NVDA
import worker from "./worker/probe.js";

const sym = process.argv[2] || "NVDA";
const req = new Request(`http://localhost/options?symbol=${sym}`);
const res = await worker.fetch(req, {}, {});
const txt = await res.text();

console.log("worker status :", res.status);
console.log("upstream      :", res.headers.get("x-upstream-status"));
console.log("ms            :", res.headers.get("x-ms"));

try {
  const j = JSON.parse(txt);
  if (j.error) {
    console.log("error         :", j.error);
  } else {
    const r = j.optionChain.result[0];
    const q = r.quote;
    console.log("symbol        :", r.underlyingSymbol);
    console.log("spot          :", q.regularMarketPrice, "| delayedBy:", q.exchangeDataDelayedBy);
    console.log("expiries      :", r.expirationDates.length);
    console.log("first exp rows:", r.options[0].calls.length, "calls /", r.options[0].puts.length, "puts");
  }
} catch (e) {
  console.log("non-JSON body :", txt.slice(0, 200));
}
