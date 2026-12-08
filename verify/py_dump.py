"""验证用：跑一遍 Python 版，抓取它实际请求到的所有原始响应 + 它的输出，
写成 JSON 供 JS 移植版在完全相同的输入上对比。

用法: python3 py_dump.py NVDA /tmp/cmp_nvda.json
"""
import datetime as dt
import importlib.util
import json
import os
import sys

PROXY = os.environ.get("HTTPS_PROXY", "http://127.0.0.1:7890")
SCRIPT = "/Users/decolo/scripts/options_key_levels.py"

spec = importlib.util.spec_from_file_location("okl", SCRIPT)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

recorded = {}
orig_curl_get = m.curl_get


def recording_curl_get(url, cookie_path, proxy, save_cookie=False):
    body = orig_curl_get(url, cookie_path, proxy, save_cookie)
    recorded[url] = body
    return body


m.curl_get = recording_curl_get

sym = sys.argv[1].upper()
out = sys.argv[2]
cookie_path = "/tmp/yf_cmp_cookie.txt"

crumb = m.init_yahoo_crumb(cookie_path, PROXY)
bundle = m.fetch_ticker_bundle(sym, crumb, cookie_path, PROXY)

payload = {
    "sym": sym,
    "today": dt.date.today().isoformat(),
    "urls": recorded,
    "bundle": bundle,
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(payload, f, ensure_ascii=False)

print(f"dumped {out} | recorded urls: {len(recorded)} | today: {payload['today']}")
print(f"python: spot={bundle['spot']} short={bundle['short']['floor_main']['strike']}~{bundle['short']['ceil_main']['strike']} "
      f"core_pc={bundle['short']['core_pc']} front_iv={bundle['front_iv']}")
