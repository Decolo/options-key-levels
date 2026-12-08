"""验证用：离线重放 py_dump.py 录下的原始响应，跑当前 Python 版 fetch_ticker_bundle，
输出与 py_dump.py 同结构的 JSON，供 verify/js_compare.mjs 逐字段对比。

不联网——原始响应全部来自录制文件。用于改完分析逻辑后确认 Python 与 JS 仍然一致。

用法: python3 verify/py_replay.py /tmp/cmp_nvda.json /tmp/replay_nvda.json
"""
import datetime as dt
import importlib.util
import json
import re
import sys

SCRIPT = "/Users/decolo/scripts/options_key_levels.py"

spec = importlib.util.spec_from_file_location("okl", SCRIPT)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

rec = json.load(open(sys.argv[1], encoding="utf-8"))
urls = rec["urls"]

by_date = {}
meta_body = None
chart_body = None
for url, body in urls.items():
    if "/v8/finance/chart/" in url:
        chart_body = body
    elif "/v7/finance/options/" in url:
        mm = re.search(r"[?&]date=(\d+)", url)
        if mm:
            by_date[int(mm.group(1))] = body
        else:
            meta_body = body


def fake_curl_get(url, cookie_path, proxy, save_cookie=False):
    if "/v8/finance/chart/" in url:
        return chart_body
    if "/v7/finance/options/" in url:
        mm = re.search(r"[?&]date=(\d+)", url)
        if mm:
            return by_date[int(mm.group(1))]
        return meta_body
    raise RuntimeError(f"录制里没有这个 URL: {url}")


m.curl_get = fake_curl_get

bundle = m.fetch_ticker_bundle(rec["sym"], "REPLAY", "/tmp/unused", "")

out = dict(rec)
out["bundle"] = bundle
out["replayed"] = True
with open(sys.argv[2], "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False)

print(f"replayed {rec['sym']} -> {sys.argv[2]} | spot={bundle['spot']} "
      f"short={bundle['short']['floor_main']['strike']}~{bundle['short']['ceil_main']['strike']} "
      f"core_pc={bundle['short']['core_pc']} front_iv={bundle['front_iv']} "
      f"iv_available={bundle['iv_available']}")
