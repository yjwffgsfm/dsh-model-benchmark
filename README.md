# dsh-model-benchmark

> 可对 DeepSeekHarness（DSH）已接入的模型，进行**首字延迟、生成速度与缓存命中率**的测试。

DSH 的「设置 → 模型」里可能接了十几家接口、几十个模型。想知道哪个快、哪个慢、哪个缓存命中好，靠感觉不靠谱。这个插件把测量搬进 DSH：不用另开网页、不用再填一遍 API Key，选好模型点一下就有数。

## 特性

- **自动发现**：直接从宿主读出已接入的接口与模型目录，不需要手工填写任何地址或密钥。
- **贴着模型选**：输入框工具行里有一颗仪表盘按钮，点它就用你当前选中的模型打开测速台。
- **三种测试类型**：测速（TTFT / TPS / TPOT）、缓存（命中率与缓存行为判断）、两个都测。
- **口径可核对**：所有指标定义写在 [`docs/methodology.md`](docs/methodology.md)，代码只引用不复述。
- **结果留得住**：逐行落盘、可导出 JSON / CSV、可一键清空。
- **不碰密钥**：调用一律走宿主 `ctx.llm`，插件从不读取、也不存储任何凭据。

## 入口

两个入口，都能打开同一个面板：

| 入口 | 位置 | 行为 |
|---|---|---|
| 输入框旁的仪表盘 | composer 工具行，模型选择器左侧 | 读取你当前选中的模型，带着它打开测速台 |
| 右栏 guide 卡片 | 右侧栏的指南页 | 直接打开测速台，不预设模型 |

面板本身是右侧栏的一个标签，宽度跟着右栏走，表格可横向滚动。

DSH 按会话记住右栏的展开状态，重启后原样恢复。本插件在页面加载后的三秒内看到右栏已展开就替宿主收回一次，收起即停；你亲手打开过的右栏不会被它关掉（见 [`docs/adr/0006-collapse-on-startup.md`](docs/adr/0006-collapse-on-startup.md)）。

## 使用

参数区的初始值来自宿主：插件设置里的「默认测试次数 / 预热 / 单次上限 / 上下文」经 `/health` 的 `defaults` 下发，改设置就改面板默认；宿主应答未到时用内置兜底值（见 [`docs/adr/0007-panel-defaults-from-host.md`](docs/adr/0007-panel-defaults-from-host.md)）。

1. 选接口（provider）→ 选模型。模型选择器默认折叠成一行，**点开那一行本身就是输入框**，输入即过滤，选中或按 `Esc` 收起。
2. 在参数区选「测试类型」：
   - **测速**：预热 N 次后测 M 次，取中位数 → TTFT / TPS / TPOT；
   - **缓存**：冷启动 → 原样重放 ×M → 换尾部 A/B → 换前缀对照 → 命中率与缓存行为判断；
   - **两个都测**：先跑测速段，再接着跑缓存段，结果进同一张表，汇总取两段各自的指标。
3. 点「开始」。过程中能看到实时字数与首字时间，每跑完一步就落一行结果。
4. 用「导出 JSON / CSV」拿走数据，用「清空结果」清掉落盘历史。

### 上下文填充量怎么写

「上下文」那一格可输入，用来把 prompt 撑长、检验前缀缓存。认这些写法（大小写与中英文都不挑）：

| 写法 | 含义 | 结果 |
|---|---|---|
| `0` | 不填充 | 0 token |
| `4000` | 直接写 token 数 | 4000 token |
| `4k` / `4K` / `4千` | 千 | 4000 token |
| `1w` / `1W` / `1万` | 万 | 10000 token |
| `0.4M` / `40万` | 百万 / 万 | 夹到上限 200000 |
| `1,500` | 带千分位 | 1500 token |

允许小数与空格；看不懂的写法（如 `4kb`、`abc`）当次按 0 处理并在参数下方标红提示，不会静默乱跑。上限 200k token。

## 指标口径

- **TTFT**：发出请求 → 第一个非空增量，包含建连、排队、prefill；
- **TPS**：`(输出token数 - 1) / (最后一个token时刻 - 第一个token时刻)`，只算解码段；
- **TPOT**：上式倒数，用于看抖动；
- **命中率**：`命中token数 / 本次prompt token数`，取「原样重放」的中位数，属于同 prompt 立刻重放的上限值。

完整定义、边界条件与实测依据见 [`docs/methodology.md`](docs/methodology.md)（单一事实来源）。

## 隐私与安全

- **不读密钥**：插件代码里没有 `apiKey` / `Authorization` / `Bearer`，也没有直连任何接口地址；模型调用一律经宿主 `ctx.llm`，凭据由 DSH 在适配器内部注入。
- **不存内容**：落盘只记指标与标识，不存 prompt 正文、不存模型回复；prompt 只留字符数（`promptChars`）。
- **落盘位置**：`<DSH_HOME>/storages/dsh-model-benchmark/runs.json`，默认最多 500 行。
- **只服务本机**：所有路由只接受回环地址；写操作另外要求 `application/json` 且同源，挡掉本机其它网页的跨站请求。
- **唯一可能夹带外部信息的位置**是适配器的报错文本（原样保存并显示在面板），正常情况是「无效的 key」这类描述，不含密钥本身。

## 宿主接口

插件在宿主侧只注册这几条只服务本机的路由：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/dsh-model-benchmark/health` | 存活、版本、`llm` 是否可用 |
| GET | `/api/dsh-model-benchmark/current` | 当前输入框选中的 `{provider, model}` |
| GET | `/api/dsh-model-benchmark/targets` | 接口 + 模型清单（5 分钟缓存） |
| POST | `/api/dsh-model-benchmark/refresh` | 强制刷新清单 |
| POST | `/api/dsh-model-benchmark/run` | SSE：跑一轮并逐帧回结果 |
| GET | `/api/dsh-model-benchmark/history` | 已落盘的结果行 |
| POST | `/api/dsh-model-benchmark/history/clear` | 清空结果 |

## 配置

在 DSH 的插件页里可改，都可以留空用默认：

| 键 | 默认 | 说明 |
|---|---|---|
| `defaultRuns` | 3 | 面板默认测试次数 |
| `defaultWarmup` | 1 | 面板默认预热次数 |
| `defaultMaxTokens` | 128 | 面板默认单次输出上限 |
| `defaultContextTokens` | 0 | 面板默认上下文填充量 |
| `historyLimit` | 500 | 历史最多保留多少行 |
| `discoveryTimeoutMs` | 8000 | 单个接口的模型发现超时 |
