# options-key-levels

美股期权关键价位在线看板：输入代码即可看 OI 支撑位/阻力位、30 日价格投影、关键价位活跃度、IV 期限结构四张图。

在线地址：https://decolo.github.io/options-key-levels/

## 结构

```
worker/            Cloudflare Worker（服务端抓 Yahoo 期权链 + 分析）
  index.js         /api/options?symbol=NVDA，含缓存与 CORS 白名单
  analyze.js       options_key_levels.py 的 JS 移植版
  probe.js         探路用，已废弃
docs/              GitHub Pages 静态站（main 分支 /docs 部署）
  index.html       页面骨架与样式
  app.js           渲染逻辑 + 输入框
  vendor/          ECharts
verify/            Python 与 JS 移植版的一致性对比
tools/extract_site.py  从本机 options_key_levels.py 模板抽出 docs/
```

## 部署

Worker：

```
npx wrangler deploy
```

静态站：推送 main 后 GitHub Pages 自动从 `/docs` 发布。

## 验证移植一致性

```
python3 verify/py_dump.py NVDA /tmp/cmp_nvda.json
node verify/js_compare.mjs /tmp/cmp_nvda.json
```

用同一份原始响应分别跑 Python 与 JS，逐字段对比，输出 `RESULT: IDENTICAL` 才算通过。

## 数据说明

- 数据源 Yahoo Finance 期权链，报价延迟 15 分钟。
- OI 是交易所日终结算数据，盘中不更新，只有 Volume 和现价会变。
- 无买卖方向，PCR 只能读"哪边堆得重"。
- Worker 缓存：美股盘中 60 秒，盘后 600 秒。
