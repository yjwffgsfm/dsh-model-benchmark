window.__ModuleLoader__.load({
  id: '@yjwffgsfm/dsh-model-benchmark',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const react = require('react')
    const h = react.createElement

    /** 字典命名空间。 */
    const NS = 'modelBenchmark'
    /** 右侧栏标签 id；同时也是正文插槽的 key。 */
    const TAB_ID = 'dsh-model-benchmark'
    /** 标签类型；`openTab` 按它打开。 */
    const TAB_KIND = 'model-benchmark'
    /** 宿主半侧的路由前缀，与 lib/index.js 的 ROUTES 对齐。 */
    const API_BASE = '/api/dsh-model-benchmark'
    /** 面板里一次最多渲染多少行结果（历史可以更长）。 */
    const MAX_VISIBLE_ROWS = 80
    /**
     * 面板参数的回退值。
     *
     * 可用时以宿主 `/health` 下发的 `defaults`（来自 `core.DEFAULTS` 与插件 Config）为准，
     * 这里只负责宿主应答未到的那一帧，须与 `core.DEFAULTS` 逐项一致。
     */
    const PANEL_DEFAULTS = {
      mode: 'speed',
      runs: 3,
      warmup: 1,
      maxTokens: 128,
      contextTokens: 0,
    }
    /** 启动收起的观察间隔：右栏恢复发生在会话挂载后不久。 */
    const STARTUP_COLLAPSE_POLL_MS = 100
    /** 启动收起的观察窗口；过时不候，免得一直盯着一列本来就不展开的右栏。 */
    const STARTUP_COLLAPSE_WINDOW_MS = 3000
    /** 右栏控制器：服务上线时拿到，下线时清空；点按钮与标签注册都读它。 */
    let rightController = null
    /** 右栏服务就绪前被点过一次按钮：注册完成后补开一次，不让点击落空。 */
    let pendingOpen = false
    /** 用户本次会话里亲手开过右栏：启动收起到此为止，不再跟用户抢。 */
    let startupCollapseReleased = false
    /** 宿主下发的参数基线（`/health` 的 `defaults`）；为空时面板用 PANEL_DEFAULTS。 */
    let panelDefaults = null

    /* ------------------------------------------------------------ 字典 */

    const zh = {
      tabTitle: '模型测速',
      tabGuide: '测 DSH 已接入接口的首字延迟、生成速度与缓存命中率',
      title: '模型测速台',
      subtitle: '接口与模型来自 DSH 当前配置，调用走宿主已有凭据',
      refresh: '刷新接口',
      refreshing: '刷新中…',
      search: '输入即搜索…',
      providers: '接口',
      noModelMatch: '这个接口下没有匹配的模型',
      noProviders: '宿主还没有接入任何接口，先去「设置 → 模型」加一个',
      noLlm: '宿主未装载模型服务（llm），这个面板暂时用不了',
      loadFailed: '接口清单读取失败',
      params: '参数',
      testType: '测试类型',
      testTypeFull: '测速只量首字与速度；缓存只量命中率；两个都测则先测速再接着跑缓存',
      modeSpeed: '测速',
      modeCache: '缓存',
      modeBoth: '两个都测',
      runs: '测试次数',
      runsFull: '测量次数（预热不计入）',
      warmup: '预热',
      warmupFull: '预热次数（只焐热，不进汇总）',
      maxTokens: '上限',
      maxTokensFull: '单次输出 token 上限',
      context: '上下文',
      contextFull: '上下文填充量（约等于 token 数）',
      contextPlaceholder: '0 / 4k / 1w',
      contextHint: '支持 4000（token）、4k / 4千、1w / 1万、0.4M / 40万；上限 200k',
      contextInvalid: '这个填充量写法不认识，本次按 0 处理（可用 4000 / 4k / 1w）',
      temperature: '温度',
      temperatureFull: '温度，留空则不传，交给模型默认值',
      chooseModel: '选择模型',
      cancelPick: '收起',
      temperatureAuto: '默认',
      start: '开始',
      stop: '停止',
      clear: '清空结果',
      exportJson: '导出 JSON',
      exportCsv: '导出 CSV',
      chooseFirst: '先选一个接口和一个模型',
      running: '进行中',
      ttft: '首字延迟',
      tps: '生成速度',
      hitRate: '缓存命中',
      sec: 's',
      tpsUnit: 'tok/s',
      statusIdle: '选好模型和参数，点开始',
      statusPlan: '共 {n} 步',
      statusStep: '第 {i}/{n} 步 · {label}',
      statusDone: '测速完成',
      statusAborted: '已中断',
      statusFailed: '失败',
      liveStream: '已收到 {n} 字',
      summaryPrefix: '汇总',
      failedRows: '{n} 行失败',
      estimated: '整段到达，生成速度不可测（TTFT 含整段等待）',
      usageMissing: '这个接口没有上报缓存字段，命中率算不出来',
      history: '结果',
      historyEmpty: '还没有结果，跑一轮试试',
      colIndex: '#',
      colMode: '模式',
      colTtft: '首字(s)',
      colOut: '输出',
      colTps: 'tok/s',
      colTpot: 'TPOT',
      colPrompt: 'prompt',
      colCache: '命中',
      colTotal: '总耗时',
      colError: '错误',
      footer: 'TTFT 含建连/prefill；TPS 只算解码；命中率为同 prompt 立刻重放的上限值',
      cancelHint: '断开面板或点停止都会 abort 上游请求',
      openHere: '测这个模型',
    }

    const en = {
      tabTitle: 'Model benchmark',
      tabGuide: 'Measure first-token latency, generation speed and cache hit rate for providers wired into DSH',
      title: 'Model benchmark',
      subtitle: 'Providers and models come from the current DSH config; calls reuse existing credentials',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      search: 'Type to search…',
      providers: 'Provider',
      noModelMatch: 'No model matches in this provider',
      noProviders: 'No provider is wired yet — add one in Settings → Models',
      noLlm: 'The host has no model service (llm); this panel is unavailable',
      loadFailed: 'Failed to read the provider list',
      params: 'Parameters',
      testType: 'Type',
      testTypeFull: 'Speed measures TTFT and throughput; Cache measures hit rate; Both runs speed then cache',
      modeSpeed: 'Speed',
      modeCache: 'Cache',
      modeBoth: 'Both',
      runs: 'Runs',
      runsFull: 'Measured runs (warmup excluded)',
      warmup: 'Warm',
      warmupFull: 'Warmup calls (not aggregated)',
      maxTokens: 'Max',
      maxTokensFull: 'Max output tokens per call',
      context: 'Ctx',
      contextFull: 'Context padding (approximate tokens)',
      contextPlaceholder: '0 / 4k / 10k',
      contextHint: 'Accepts 4000 (tokens), 4k / 4K, 1w (10000), 0.4M; capped at 200k',
      contextInvalid: 'Unrecognized value; this run uses 0 (try 4000 / 4k / 1w)',
      temperature: 'Temp',
      temperatureFull: 'Temperature; leave empty to use the model default',
      chooseModel: 'Choose a model',
      cancelPick: 'Close',
      temperatureAuto: 'default',
      start: 'Start',
      stop: 'Stop',
      clear: 'Clear results',
      exportJson: 'Export JSON',
      exportCsv: 'Export CSV',
      chooseFirst: 'Pick a provider and a model first',
      running: 'Running',
      ttft: 'TTFT',
      tps: 'Throughput',
      hitRate: 'Cache hit',
      sec: 's',
      tpsUnit: 'tok/s',
      statusIdle: 'Pick a model and parameters, then start',
      statusPlan: '{n} steps',
      statusStep: 'Step {i}/{n} · {label}',
      statusDone: 'Benchmark finished',
      statusAborted: 'Stopped',
      statusFailed: 'Failed',
      liveStream: '{n} chars received',
      summaryPrefix: 'Summary',
      failedRows: '{n} failed rows',
      estimated: 'Delivered as one chunk; generation speed cannot be measured (TTFT includes the whole wait)',
      usageMissing: 'This provider reports no cache fields; hit rate is unavailable',
      history: 'Results',
      historyEmpty: 'No results yet — run one',
      colIndex: '#',
      colMode: 'Mode',
      colTtft: 'TTFT (s)',
      colOut: 'Out',
      colTps: 'tok/s',
      colTpot: 'TPOT',
      colPrompt: 'prompt',
      colCache: 'Hit',
      colTotal: 'Total',
      colError: 'Error',
      footer: 'TTFT covers connect + prefill; TPS covers decoding only; hit rate is the upper bound of an immediate replay',
      cancelHint: 'Closing the panel or pressing Stop aborts the upstream request',
      openHere: 'Benchmark this model',
    }

    /* ------------------------------------------------------------ 样式 */

    /** 样式表 id：幂等挂载用（重复 apply 不会插第二遍）。 */
    const STYLE_ID = 'dsh-model-benchmark-style'

    const CSS = `
.mbm-root { display:flex; flex-direction:column; gap:10px; padding:12px 12px 20px; height:100%;
  overflow:auto; color:var(--dsw-alias-label-primary); box-sizing:border-box; }
.mbm-root * { box-sizing:border-box; }
.mbm-head { display:flex; align-items:baseline; gap:8px; }
.mbm-head-title { font-size:1.08em; font-weight:600; }
.mbm-head-sub { color:var(--dsw-alias-label-secondary); font-size:0.88em; flex:1; min-width:0;
  overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mbm-link { background:none; border:none; padding:0; cursor:pointer; font-size:0.88em;
  color:var(--dsw-alias-brand-primary); }
.mbm-link[disabled] { color:var(--dsw-alias-state-idle-primary); cursor:default; }
.mbm-block { display:flex; flex-direction:column; gap:6px; }
.mbm-label { font-size:0.88em; color:var(--dsw-alias-label-secondary); display:flex; align-items:center; gap:6px; }
.mbm-chips { display:flex; flex-wrap:wrap; gap:6px; }
.mbm-chip { padding:4px 10px; border-radius:999px; cursor:pointer; font-size:0.88em;
  border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-secondary); max-width:100%; overflow:hidden; text-overflow:ellipsis;
  white-space:nowrap; }
.mbm-chip:hover { border-color:var(--dsw-alias-border-l2); color:var(--dsw-alias-label-primary); }
.mbm-chip[data-on="1"] { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary);
  background:var(--dsw-alias-bg-layer-1); }
.mbm-models { max-height:190px; overflow:auto; border:1px solid var(--dsw-alias-border-l1);
  border-radius:8px; background:var(--dsw-alias-bg-layer-1); }
.mbm-model { display:flex; align-items:center; gap:6px; padding:5px 8px; cursor:pointer;
  border-bottom:1px solid var(--dsw-alias-border-l1); }
.mbm-model:last-child { border-bottom:none; }
.mbm-model:hover { background:var(--dsw-alias-bg-layer-2); }
.mbm-model[data-on="1"] { background:var(--dsw-alias-bg-layer-2); }
.mbm-model[data-on="1"] .mbm-model-name { color:var(--dsw-alias-brand-primary); font-weight:600; }
.mbm-model-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mbm-model-id { color:var(--dsw-alias-label-secondary); font-size:0.78em; font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
  max-width:42%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mbm-note { color:var(--dsw-alias-label-secondary); font-size:0.88em; }
.mbm-note[data-kind="err"] { color:var(--dsw-alias-state-error-primary); }
.mbm-picker { display:flex; align-items:center; gap:8px; width:100%; padding:5px 8px; cursor:pointer;
  border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary); text-align:left; font-size:1em; }
.mbm-picker:hover { border-color:var(--dsw-alias-border-l2); }
.mbm-picker[data-open="1"] { border-color:var(--dsw-alias-brand-primary); }
.mbm-pickrow { display:flex; align-items:center; gap:6px; }
.mbm-pickrow > .mbm-picker { flex:1; min-width:0; }
/* 展开时那一行本身就是搜索框，不额外渲染输入框 */
input.mbm-picker { outline:none; font:inherit; font-size:1em; cursor:text; }
input.mbm-picker::placeholder { color:var(--dsw-alias-label-secondary); }
.mbm-caretbtn { flex:none; width:26px; height:26px; display:inline-flex; align-items:center;
  justify-content:center; border-radius:6px; border:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); cursor:pointer;
  font-size:0.78em; line-height:1; }
.mbm-caretbtn:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l2); }
.mbm-picker-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  font-weight:600; }
.mbm-picker-id { color:var(--dsw-alias-label-secondary); font-size:0.78em; max-width:46%;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace; overflow:hidden; text-overflow:ellipsis;
  white-space:nowrap; }
.mbm-caret { color:var(--dsw-alias-label-secondary); font-size:0.78em; flex:none; }
.mbm-params { display:flex; align-items:center; flex-wrap:wrap; gap:6px 12px; }
.mbm-field { display:flex; align-items:center; gap:4px; }
.mbm-field > span { font-size:0.88em; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
.mbm-field input, .mbm-field select { width:56px; padding:3px 4px; font-size:0.88em; border-radius:6px;
  border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary); outline:none; text-align:center; }
.mbm-field select { width:72px; text-align:left; }
/* 上下文填充量是可输入的：带单位的文本比下拉好用，宽度也给它多一点 */
.mbm-field input.mbm-field-text { width:92px; text-align:left; }
.mbm-field input[data-bad="1"] { border-color:var(--dsw-alias-state-error-primary); }
.mbm-seg { display:flex; border:1px solid var(--dsw-alias-border-l1); border-radius:6px; overflow:hidden; }
.mbm-seg button { border:none; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary);
  font-size:0.88em; padding:4px 10px; cursor:pointer; }
.mbm-seg button[data-on="1"] { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-brand-primary); }
.mbm-actions { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.mbm-btn { padding:6px 12px; border-radius:6px; font-size:1em; cursor:pointer;
  border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-primary); }
.mbm-btn:hover { border-color:var(--dsw-alias-border-l2); }
/* 主按钮用「品牌色描边 + 淡淡底色」，不做品牌色实心填充：品牌色在暗色主题下接近
   白色，实心配浅色文字会糊成一块白；描边方案里文字始终是主文字色，任何主题都可见。 */
.mbm-btn[data-variant="primary"] { background:var(--dsw-alias-bg-layer-2);
  background:color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, var(--dsw-alias-bg-layer-2));
  border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-label-primary); font-weight:700; }
.mbm-btn[data-variant="primary"]:hover { border-color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb, var(--dsw-alias-brand-primary) 32%, var(--dsw-alias-bg-layer-2)); }
.mbm-btn[data-variant="danger"] { border-color:var(--dsw-alias-state-error-primary);
  color:var(--dsw-alias-state-error-primary); }
/* 禁用态必须保留可读轮廓：整体降 opacity 会在浅色主题下糊成白块。 */
.mbm-btn[disabled] { opacity:1; cursor:not-allowed; background:transparent;
  border-color:var(--dsw-alias-border-l1); color:var(--dsw-alias-state-idle-primary); font-weight:500; }
.mbm-status { font-size:0.88em; color:var(--dsw-alias-label-secondary); min-height:15px; }
.mbm-status[data-kind="err"] { color:var(--dsw-alias-state-error-primary); }
.mbm-status[data-kind="ok"] { color:var(--dsw-alias-state-success-primary); }
.mbm-cards { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px; }
.mbm-card { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:6px 8px;
  background:var(--dsw-alias-bg-layer-1); }
.mbm-card-k { font-size:0.78em; color:var(--dsw-alias-label-secondary); }
.mbm-card-v { font-size:1.35em; font-weight:600; font-variant-numeric:tabular-nums; }
.mbm-card-u { font-size:0.78em; color:var(--dsw-alias-label-secondary); margin-left:2px; }
.mbm-tablewrap { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; overflow:auto;
  background:var(--dsw-alias-bg-layer-1); max-height:260px; }
.mbm-table { border-collapse:collapse; width:100%; font-size:0.88em; }
.mbm-table th, .mbm-table td { padding:4px 6px; text-align:right; white-space:nowrap;
  border-bottom:1px solid var(--dsw-alias-border-l1); font-variant-numeric:tabular-nums; }
.mbm-table th { position:sticky; top:0; background:var(--dsw-alias-bg-layer-2); z-index:1;
  color:var(--dsw-alias-label-secondary); font-weight:500; }
.mbm-table th:first-child, .mbm-table td:first-child,
.mbm-table th:nth-child(2), .mbm-table td:nth-child(2) { text-align:left; }
.mbm-table tr:last-child td { border-bottom:none; }
.mbm-table td[data-mode="mode"] { color:var(--dsw-alias-label-secondary); }
.mbm-table td[data-hit="1"] { color:var(--dsw-alias-state-success-primary); }
.mbm-table td[data-hit="2"] { color:var(--dsw-alias-state-warn-primary); }
.mbm-table td[data-hit="0"] { color:var(--dsw-alias-label-secondary); }
.mbm-rowerr { color:var(--dsw-alias-state-error-primary); }
.mbm-empty { padding:10px; color:var(--dsw-alias-label-secondary); font-size:0.88em; text-align:center; }
.mbm-foot { color:var(--dsw-alias-label-secondary); font-size:0.78em; line-height:1.5; }
/* 输入框旁那颗：贴着模型选择器放，按钮自身的留白与宿主那点 gap 都用负边距吃掉 */
.mbm-inline-btn { display:inline-flex; align-items:center; justify-content:flex-end; gap:0;
  height:24px; width:22px; padding:0; margin-right:-6px; border-radius:6px;
  border:1px solid transparent; cursor:pointer; background:transparent;
  color:var(--dsw-alias-label-secondary); font-size:0.88em; }
.mbm-inline-btn:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary);
  border-color:var(--dsw-alias-border-l1); }
`

    /** 挂样式表：按 id 幂等，卸载时移除（引用计数留给宿主的重载场景）。 */
    function injectStyles() {
      if (typeof document === 'undefined') return () => {}
      let tag = document.getElementById(STYLE_ID)
      if (!tag) {
        tag = document.createElement('style')
        tag.id = STYLE_ID
        tag.dataset.dshModelBenchmark = '1'
        tag.textContent = CSS
        document.head.appendChild(tag)
      }
      let released = false
      return () => {
        if (released) return
        released = true
        const current = document.getElementById(STYLE_ID)
        if (current) current.remove()
      }
    }

    /* ------------------------------------------------------------ 小工具 */

    function fmt(value, digits = 1) {
      if (value === null || value === undefined || Number.isNaN(value)) return '—'
      const n = Number(value)
      if (!Number.isFinite(n)) return '—'
      return n.toFixed(digits)
    }

    /** 毫秒 → 秒，固定一位小数（首字延迟的展示单位）。 */
    function fmtSec(ms) {
      if (ms === null || ms === undefined) return '—'
      const n = Number(ms)
      if (!Number.isFinite(n)) return '—'
      return (n / 1000).toFixed(1)
    }

    function fmtInt(value) {
      if (value === null || value === undefined) return '—'
      const n = Number(value)
      return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—'
    }

    /**
     * 上下文填充量的输入解析（与 lib/core.js 的 parseContextText 同一套规则）。
     *
     * `4000` = token；`4k` / `4千` = 4000；`1w` / `1万` = 10000；`0.4M` / `40万`。
     * 允许小数与千分位逗号，解析不出来返回 null。
     */
    function parseContextText(text) {
      if (typeof text !== 'string' && typeof text !== 'number') return null
      const raw = String(text)
        .trim()
        .replace(/[,，_\s]/g, '')
      if (raw === '') return null
      const matched = raw.match(/^(\d+(?:\.\d+)?)(k|K|千|w|W|万|m|M|百万)?$/)
      if (!matched) return null
      const value = Number(matched[1])
      if (!Number.isFinite(value)) return null
      const unit = matched[2] ?? ''
      const scale = unit === '' ? 1 : /^(k|K|千)$/.test(unit) ? 1000 : /^(w|W|万)$/.test(unit) ? 10_000 : 1_000_000
      return Math.max(0, Math.min(200_000, Math.round(value * scale)))
    }

    function hitTag(rate) {
      if (rate === null || rate === undefined) return ['—', '0']
      if (rate >= 50) return [`${fmt(rate, 1)}%`, '1']
      if (rate > 0) return [`${fmt(rate, 1)}%`, '2']
      return [`${fmt(rate, 1)}%`, '0']
    }

    async function readJson(response) {
      const text = await response.text().catch(() => '')
      if (!text) return {}
      try {
        return JSON.parse(text)
      } catch {
        return { error: text.slice(0, 300) }
      }
    }

    async function getJson(path) {
      const response = await fetch(path, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
      const data = await readJson(response)
      if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
      return data
    }

    async function postJson(path, body) {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body ?? {}),
      })
      const data = await readJson(response)
      if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
      return data
    }

    /**
     * 跑一轮 `/run` 并逐帧回调。
     *
     * 帧格式是 `data: <json>\n\n`（宿主另有 `: ping` 心跳），按空行切帧最稳；
     * 一次 read 可能拿到半帧，所以缓冲要一直留着尾部。
     */
    async function streamRun(body, onFrame, signal) {
      const response = await fetch(`${API_BASE}/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
        signal,
      })
      if (!response.ok) {
        const data = await readJson(response)
        throw new Error(data?.error || `HTTP ${response.status}`)
      }
      if (!response.body) throw new Error('宿主没有返回流式响应')

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let split = buffer.indexOf('\n\n')
        while (split >= 0) {
          const frame = buffer.slice(0, split)
          buffer = buffer.slice(split + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (!payload) continue
            let parsed
            try {
              parsed = JSON.parse(payload)
            } catch {
              continue
            }
            onFrame(parsed)
          }
          split = buffer.indexOf('\n\n')
        }
      }
    }

    function download(filename, text, mime) {
      const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    }

    function csvOf(rows) {
      const head = ['序号', '模式', '接口', '模型', 'TTFT(s)', '输出token', 'tok/s', 'TPOT(ms)', 'prompt', '命中率(%)', '总耗时(ms)', '错误', '时间']
      const lines = [head.join(',')]
      const safeText = (value) => {
        const text = String(value)
        return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
      }
      rows.forEach((row, index) => {
        lines.push(
          [
            index + 1,
            row.mode ?? '',
            row.provider ?? '',
            row.model ?? '',
            row.ttftMs === null || row.ttftMs === undefined ? '' : (Number(row.ttftMs) / 1000).toFixed(1),
            row.outTokens ?? '',
            row.tps ?? '',
            row.tpotMs ?? '',
            row.promptTokens ?? '',
            row.hitRate === null || row.hitRate === undefined ? '' : Number(row.hitRate).toFixed(1),
            row.totalMs ?? '',
            row.error ?? '',
            row.at ? new Date(row.at).toLocaleString('zh-CN') : '',
          ]
            .map((value) => `"${safeText(value).replace(/"/g, '""')}"`)
            .join(','),
        )
      })
      return `\uFEFF${lines.join('\r\n')}`
    }

    /* ------------------------------------------------------------ 图标 */

    function BenchIcon() {
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M2.2 11.4a6.4 6.4 0 1 1 11.6 0',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }),
        h('path', { d: 'M8 10.6 10.9 6.6', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
        h('circle', { cx: 8, cy: 11, r: 1.25, fill: 'currentColor' }),
        h('path', { d: 'M4.1 8.4h1.2M10.7 8.4h1.2', stroke: 'currentColor', strokeWidth: 1.1, strokeLinecap: 'round' }),
      )
    }

    /* ------------------------------------------------------------ 打开标签 */

    /**
     * 输入框旁那颗按钮 → 面板 的一条通道。
     *
     * 按钮在 composer 里，面板在右栏，两者不是父子关系，所以用一个模块级的小总线：
     * 按钮把「当前模型」推上来，面板订阅；面板晚挂载也没关系，挂载时先读一次现值。
     */
    const targetBus = (() => {
      let current = null
      const listeners = new Set()
      return {
        get() {
          return current
        },
        set(next) {
          current = next
          for (const listener of listeners) {
            try {
              listener(next)
            } catch {
              /* 单个面板出错不影响别的 */
            }
          }
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    })()

    /** 打开右侧栏并切到本插件的标签。服务缺失时记下这次点击，等就绪后补开。 */
    function openBenchTab(ctx) {
      // 用户亲手打开：启动收起让位，别把刚打开的面板又关掉。
      startupCollapseReleased = true
      try {
        ctx.get?.('layout')?.openRightbar?.(true, false)
      } catch (error) {
        console.warn('[dsh-model-benchmark] openRightbar failed:', error?.message ?? error)
      }
      const controller = rightController ?? readSidebarRight(ctx)
      if (typeof controller?.openTab !== 'function') {
        pendingOpen = true
        return
      }
      try {
        controller.openTab(TAB_KIND)
        pendingOpen = false
      } catch (error) {
        pendingOpen = true
        console.warn('[dsh-model-benchmark] openTab failed:', error?.message ?? error)
      }
    }

    /** 读 `sidebarRight` 服务；服务未提供或已下线时返回 undefined。 */
    function readSidebarRight(ctx) {
      if (!ctx) return undefined
      try {
        return ctx.get?.('sidebarRight')
      } catch {
        return undefined
      }
    }

    /**
     * 启动时把右栏收起来。
     *
     * 右栏的展开状态跟着会话一起落在 localStorage 里，DSH 每次启动都由宿主原样
     * 恢复，插件够不着那次恢复。这里只是在页面加载后的短窗口里盯着：看到右栏已经
     * 展开就收起一次，收起成功即停；用户亲手开过右栏（`startupCollapseReleased`）
     * 或者窗口到期，也立刻停。
     *
     * @param host - 座位上下文，用来挂卸载时的清理。
     * @param controller - `sidebarRight` 控制器；接口不全时不做任何事。
     * @returns 停表函数，调用后不再观察。
     */
    function collapseRightbarOnStartup(host, controller) {
      const canCollapse =
        typeof controller?.isExpanded === 'function' && typeof controller?.toggleExpanded === 'function'
      if (!canCollapse) return () => {}
      const startedAt = Date.now()
      let timer = null
      const stop = () => {
        if (timer === null) return
        clearInterval(timer)
        timer = null
      }
      const attempt = () => {
        if (startupCollapseReleased || Date.now() - startedAt > STARTUP_COLLAPSE_WINDOW_MS) {
          stop()
          return
        }
        let expanded = false
        try {
          expanded = controller.isExpanded() === true
        } catch {
          return
        }
        if (!expanded) return
        try {
          controller.toggleExpanded()
          stop()
        } catch (error) {
          console.warn('[dsh-model-benchmark] 启动收起右栏失败：', error?.message ?? error)
        }
      }
      timer = setInterval(attempt, STARTUP_COLLAPSE_POLL_MS)
      attempt()
      try {
        host?.effect?.(() => stop, 'dsh-model-benchmark: collapse right sidebar on startup')
      } catch (error) {
        console.warn('[dsh-model-benchmark] 启动收起清理登记失败：', error?.message ?? error)
      }
      return stop
    }

    /**
     * 读宿主下发的参数基线，成功即缓存，之后不再请求。
     *
     * 宿主把 `core.DEFAULTS` 与插件 Config 的 `default*` 合成一份 `defaults` 挂在 `/health`，
     * 面板据此决定首帧显示的次数、上限与上下文；读不到就退回 `PANEL_DEFAULTS`。
     *
     * @returns 宿主基线，或读取失败时的 null。
     */
    async function loadPanelDefaults() {
      if (panelDefaults) return panelDefaults
      try {
        const data = await getJson(`${API_BASE}/health`)
        const defaults = data && data.defaults
        if (defaults && typeof defaults === 'object') panelDefaults = defaults
      } catch (error) {
        console.warn('[dsh-model-benchmark] 读取参数基线失败：', error?.message ?? error)
      }
      return panelDefaults
    }

    /**
     * 点输入框旁那颗按钮：先问宿主「现在选的是哪个模型」，把它推给面板，再开右栏。
     * 问不到也照样打开面板，只是不预设。
     */
    async function openBenchForCurrentModel(ctx) {
      try {
        const data = await getJson(`${API_BASE}/current`)
        const selection = data && data.selection
        if (selection && selection.provider && selection.model) {
          targetBus.set({ provider: selection.provider, model: selection.model })
        }
      } catch (error) {
        console.warn('[dsh-model-benchmark] 读取当前模型失败：', error?.message ?? error)
      }
      openBenchTab(ctx)
    }

    /* ------------------------------------------------------------ 面板 */

    function BenchPanel(props) {
      const t = typeof props?.t === 'function' ? props.t : (key) => zh[key] ?? key
      const [targets, setTargets] = react.useState({ loading: true, data: null, error: '' })
      const [provider, setProvider] = react.useState('')
      const [model, setModel] = react.useState('')
      const [query, setQuery] = react.useState('')
      const [pickerOpen, setPickerOpen] = react.useState(false)
      // 首帧用宿主基线；还没拿到就用兜底值，挂载后由下面的 effect 补齐。
      const initial = panelDefaults ?? PANEL_DEFAULTS
      const [mode, setMode] = react.useState(initial.mode)
      const [runs, setRuns] = react.useState(initial.runs)
      const [warmup, setWarmup] = react.useState(initial.warmup)
      const [maxTokens, setMaxTokens] = react.useState(initial.maxTokens)
      const [contextText, setContextText] = react.useState(String(initial.contextTokens))
      const [temperature, setTemperature] = react.useState('')
      const [running, setRunning] = react.useState(false)
      const [status, setStatus] = react.useState({ text: t('statusIdle'), kind: '' })
      const [live, setLive] = react.useState({ chars: 0, ttftMs: null })
      const [sessionRows, setSessionRows] = react.useState([])
      const [historyRows, setHistoryRows] = react.useState([])
      const [summary, setSummary] = react.useState(null)
      const abortRef = react.useRef(null)
      const mountedRef = react.useRef(true)
      const runningRef = react.useRef(false)
      const planRef = react.useRef({ total: 0 })

      // 宿主基线晚到：只补齐还停在兜底值上的字段，用户已经动过的保持不动。
      react.useEffect(() => {
        if (panelDefaults) return undefined
        let alive = true
        void loadPanelDefaults().then((defaults) => {
          if (!alive || !defaults) return
          setMode((current) => (current === PANEL_DEFAULTS.mode ? defaults.mode ?? current : current))
          setRuns((current) => (current === PANEL_DEFAULTS.runs ? defaults.runs ?? current : current))
          setWarmup((current) => (current === PANEL_DEFAULTS.warmup ? defaults.warmup ?? current : current))
          setMaxTokens((current) => (current === PANEL_DEFAULTS.maxTokens ? defaults.maxTokens ?? current : current))
          setContextText((current) =>
            current === String(PANEL_DEFAULTS.contextTokens) ? String(defaults.contextTokens ?? current) : current,
          )
        })
        return () => {
          alive = false
        }
      }, [])

      react.useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          try {
            abortRef.current?.abort()
          } catch {
            /* 已经断了 */
          }
        }
      }, [])

      // 输入框旁那颗按钮推进来的「当前模型」：挂载时先取一次现值，之后订阅更新。
      react.useEffect(() => {
        const apply = (next) => {
          if (!next || !next.provider || !next.model) return
          setProvider(next.provider)
          setModel(next.model)
          setPickerOpen(false)
          setQuery('')
        }
        apply(targetBus.get())
        return targetBus.subscribe(apply)
      }, [])

      const applyTargets = react.useCallback((data) => {
        setTargets({ loading: false, data, error: '' })
      }, [])

      const loadTargets = react.useCallback(
        async (force) => {
          setTargets((prev) => ({ ...prev, loading: true, error: '' }))
          try {
            const data = force ? await postJson(`${API_BASE}/refresh`, {}) : await getJson(`${API_BASE}/targets`)
            if (!mountedRef.current) return
            applyTargets(data)
          } catch (error) {
            if (!mountedRef.current) return
            setTargets({ loading: false, data: null, error: error?.message || String(error) })
          }
        },
        [applyTargets],
      )

      const loadHistory = react.useCallback(async () => {
        try {
          const data = await getJson(`${API_BASE}/history`)
          if (!mountedRef.current) return
          setHistoryRows(Array.isArray(data?.rows) ? data.rows : [])
        } catch {
          /* 历史读不到不影响测速 */
        }
      }, [])

      react.useEffect(() => {
        loadTargets(false)
        loadHistory()
      }, [loadTargets, loadHistory])

      const groups = Array.isArray(targets.data?.providers) ? targets.data.providers : []
      // 只留下真能用的接口：已注册适配器、而且确实有模型目录。
      // 声明过但没适配器的（pi-ai 完整厂商目录里 40 多条）与列不出模型的，
      // 留着也没法测，直接不显示。
      const usableGroups = groups.filter((group) => group.registered && group.models.length > 0)
      const shownGroups = usableGroups

      // 选择不另存一份真相：provider/model 只记用户点过的值，
      // 当前生效的那个每次渲染按清单推导，接口被删或被换掉时自动落回第一个可用项。
      const firstUsable = usableGroups[0]
      const activeProvider = usableGroups.some((group) => group.id === provider)
        ? provider
        : (firstUsable?.id ?? '')
      const currentGroup = usableGroups.find((group) => group.id === activeProvider) ?? null
      const modelList = Array.isArray(currentGroup?.models) ? currentGroup.models : []
      const activeModel = modelList.some((item) => item.id === model) ? model : (modelList[0]?.id ?? '')
      const activeModelName = modelList.find((item) => item.id === activeModel)?.name ?? activeModel

      // 上下文填充量：输入框里是原样文本（4k / 1w / 4000），这里解析成 token 数。
      const contextTokens = parseContextText(contextText)
      const contextInvalid = contextText.trim() !== '' && contextTokens === null
      const contextEffective = contextTokens ?? 0
      const keyword = query.trim().toLowerCase()
      const visibleModels = keyword
        ? modelList.filter(
            (item) => item.id.toLowerCase().includes(keyword) || String(item.name).toLowerCase().includes(keyword),
          )
        : modelList

      const rows = react.useMemo(() => {
        const merged = [...historyRows]
        for (const row of sessionRows) merged.push(row)
        return merged.slice(-MAX_VISIBLE_ROWS).reverse()
      }, [historyRows, sessionRows])

      const stop = react.useCallback(() => {
        try {
          abortRef.current?.abort()
        } catch {
          /* 忽略 */
        }
      }, [])

      const start = react.useCallback(async () => {
        if (runningRef.current) return
        if (!targets.data?.llm) {
          setStatus({ text: t('noLlm'), kind: 'err' })
          return
        }
        if (!activeProvider || !activeModel) {
          setStatus({ text: t('chooseFirst'), kind: 'err' })
          return
        }
        const controller = new AbortController()
        abortRef.current = controller
        runningRef.current = true
        setRunning(true)
        setSessionRows([])
        setSummary(null)
        setLive({ chars: 0, ttftMs: null })
        setStatus({ text: t('running'), kind: '' })

        const body = {
          provider: activeProvider,
          model: activeModel,
          mode,
          runs,
          warmup,
          maxTokens,
          contextTokens: contextEffective,
          temperature: temperature === '' ? null : Number(temperature),
        }

        try {
          await streamRun(
            body,
            (frame) => {
              if (!mountedRef.current) return
              if (frame.type === 'plan') {
                planRef.current = { total: Array.isArray(frame.steps) ? frame.steps.length : 0 }
                setStatus({ text: t('statusPlan', { n: planRef.current.total }), kind: '' })
                return
              }
              if (frame.type === 'step') {
                setLive({ chars: 0, ttftMs: null })
                setStatus({
                  text: t('statusStep', {
                    i: (frame.index ?? 0) + 1,
                    n: planRef.current.total,
                    label: frame.label ?? frame.mode ?? '',
                  }),
                  kind: '',
                })
                return
              }
              if (frame.type === 'delta') {
                setLive({ chars: frame.chars ?? 0, ttftMs: frame.ttftMs ?? null })
                return
              }
              if (frame.type === 'row' && frame.row) {
                setSessionRows((prev) => [...prev, frame.row])
                return
              }
              if (frame.type === 'warn') {
                setStatus({ text: String(frame.message ?? ''), kind: 'err' })
                return
              }
              if (frame.type === 'summary') {
                setSummary(frame)
                setStatus({
                  text:
                    frame.aborted === true
                      ? t('statusAborted')
                      : frame.failed > 0
                        ? t('statusDone') + ' · ' + t('failedRows', { n: frame.failed })
                        : t('statusDone'),
                  kind: frame.aborted === true ? '' : 'ok',
                })
                return
              }
              if (frame.type === 'error') {
                setStatus({ text: String(frame.message ?? t('statusFailed')), kind: 'err' })
              }
            },
            controller.signal,
          )
        } catch (error) {
          if (controller.signal.aborted) {
            if (mountedRef.current) setStatus({ text: t('statusAborted'), kind: '' })
          } else if (mountedRef.current) {
            setStatus({ text: String(error?.message || error), kind: 'err' })
          }
        } finally {
          runningRef.current = false
          if (mountedRef.current) {
            setRunning(false)
            setLive({ chars: 0, ttftMs: null })
          }
          abortRef.current = null
        }
      }, [running, targets.data, activeProvider, activeModel, mode, runs, warmup, maxTokens, contextEffective, temperature, t])

      const clearResults = react.useCallback(async () => {
        try {
          await postJson(`${API_BASE}/history/clear`, {})
          setHistoryRows([])
          setSessionRows([])
          setSummary(null)
          setStatus({ text: t('statusIdle'), kind: '' })
        } catch (error) {
          setStatus({ text: String(error?.message || error), kind: 'err' })
        }
      }, [t])

      const exportRows = react.useMemo(() => {
        const merged = [...historyRows]
        for (const row of sessionRows) merged.push(row)
        return merged
      }, [historyRows, sessionRows])

      const exportJson = react.useCallback(() => {
        // ttftMs 保留原始毫秒值；另给 ttftSec 便于直接按秒读（一位小数）。
        const rows = exportRows.map((row) => ({
          ...row,
          ttftSec:
            row && row.ttftMs !== null && row.ttftMs !== undefined && Number.isFinite(Number(row.ttftMs))
              ? Number((Number(row.ttftMs) / 1000).toFixed(1))
              : null,
        }))
        download(
          `model-benchmark-${Date.now()}.json`,
          JSON.stringify(
            { exportedAt: new Date().toISOString(), provider: activeProvider, model: activeModel, rows },
            null,
            2,
          ),
          'application/json',
        )
      }, [exportRows, activeProvider, activeModel])

      const exportCsv = react.useCallback(() => {
        download(`model-benchmark-${Date.now()}.csv`, csvOf(exportRows), 'text/csv;charset=utf-8')
      }, [exportRows])

      const noLlm = targets.data ? targets.data.llm === false : false
      const summaryCards = summary
        ? {
            ttft: summary.ttftMs,
            tps: summary.tps,
            hit: summary.hitRate,
          }
        : {
            ttft: sessionRows.length > 0 ? sessionRows[sessionRows.length - 1].ttftMs : null,
            tps:
              sessionRows.length > 0 && !sessionRows[sessionRows.length - 1].estimated
                ? sessionRows[sessionRows.length - 1].tps
                : null,
            hit: sessionRows.length > 0 ? sessionRows[sessionRows.length - 1].hitRate : null,
          }

      const lastRow = sessionRows.length > 0 ? sessionRows[sessionRows.length - 1] : null
      // 只要这一轮有任意一行报了命中字段，就说明接口会上报；「没报」只是这次没读到缓存。
      const okRows = sessionRows.filter((row) => row && row.ok)
      const sawCacheField = okRows.some((row) => row.hit !== null && row.hit !== undefined)
      const hasReplaySample = okRows.some(
        (row) => typeof row.mode === 'string' && row.mode.startsWith('原样重放'),
      )
      const usageMissing =
        mode !== 'speed' && hasReplaySample && !sawCacheField && !(summary && summary.reportsCache === true)

      return h(
        'div',
        { className: 'mbm-root' },
        h(
          'div',
          { className: 'mbm-head' },
          h('span', { className: 'mbm-head-title' }, t('title')),
          h('span', { className: 'mbm-head-sub', title: t('subtitle') }, t('subtitle')),
          h(
            'button',
            {
              type: 'button',
              className: 'mbm-link',
              disabled: targets.loading || running,
              onClick: () => loadTargets(true),
            },
            targets.loading ? t('refreshing') : t('refresh'),
          ),
        ),
        targets.error
          ? h('div', { className: 'mbm-note', 'data-kind': 'err' }, `${t('loadFailed')}：${targets.error}`)
          : null,
        noLlm ? h('div', { className: 'mbm-note', 'data-kind': 'err' }, t('noLlm')) : null,
        Array.isArray(targets.data?.warnings) && targets.data.warnings.length > 0
          ? h(
              'div',
              { className: 'mbm-note' },
              targets.data.warnings.join('；'),
            )
          : null,

        // 接口：只列真能用的（已注册 + 有模型目录）
        h(
          'div',
          { className: 'mbm-block' },
          h('div', { className: 'mbm-label' }, t('providers')),
          shownGroups.length === 0
            ? h('div', { className: 'mbm-empty' }, targets.loading ? '…' : t('noProviders'))
            : h(
                'div',
                { className: 'mbm-chips' },
                shownGroups.map((group) =>
                  h(
                    'button',
                    {
                      key: group.id,
                      type: 'button',
                      className: 'mbm-chip',
                      'data-on': group.id === activeProvider ? '1' : '0',
                      title: group.id,
                      onClick: () => {
                        setProvider(group.id)
                        setModel('')
                        setQuery('')
                        setPickerOpen(false)
                      },
                    },
                    group.name,
                    ` ${group.models.length}`,
                  ),
                ),
              ),
        ),

        // 模型：折叠式。收起时一行显示当前模型；点开同一个位置直接变成输入框
        // （不另开一个搜索框），输入即过滤，选中或按 Esc 收起。
        h(
          'div',
          { className: 'mbm-block' },
          h(
            'div',
            { className: 'mbm-pickrow' },
            pickerOpen
              ? h('input', {
                  className: 'mbm-picker',
                  'data-open': '1',
                  autoFocus: true,
                  value: query,
                  placeholder: t('search'),
                  onChange: (event) => setQuery(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Escape' || event.key === 'Enter') {
                      setPickerOpen(false)
                      setQuery('')
                    }
                  },
                })
              : h(
                  'button',
                  {
                    type: 'button',
                    className: 'mbm-picker',
                    'data-open': '0',
                    title: activeModel ? `${activeModelName} · ${activeModel}` : t('chooseModel'),
                    onClick: () => {
                      setQuery('')
                      setPickerOpen(true)
                    },
                  },
                  h('span', { className: 'mbm-picker-name' }, activeModelName || t('chooseModel')),
                  activeModel && activeModelName !== activeModel
                    ? h('span', { className: 'mbm-picker-id' }, activeModel)
                    : null,
                  h('span', { className: 'mbm-note', style: { flex: 'none' } }, `${modelList.length}`),
                  h('span', { className: 'mbm-caret' }, '▾'),
                ),
            pickerOpen
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'mbm-caretbtn',
                    title: t('cancelPick'),
                    onClick: () => {
                      setPickerOpen(false)
                      setQuery('')
                    },
                  },
                  '▴',
                )
              : null,
          ),
          pickerOpen
            ? h(
                'div',
                { className: 'mbm-models' },
                visibleModels.length === 0
                  ? h(
                      'div',
                      { className: 'mbm-empty' },
                      keyword ? t('noModelMatch') : currentGroup?.error || t('noModelMatch'),
                    )
                  : visibleModels.map((item) =>
                      h(
                        'div',
                        {
                          key: item.id,
                          className: 'mbm-model',
                          'data-on': item.id === activeModel ? '1' : '0',
                          title: item.description || item.id,
                          onClick: () => {
                            setModel(item.id)
                            setPickerOpen(false)
                            setQuery('')
                          },
                        },
                        h('span', { className: 'mbm-model-name' }, item.name),
                        h('span', { className: 'mbm-model-id' }, item.id),
                      ),
                    ),
              )
            : null,
        ),

        // 参数
        h(
          'div',
          { className: 'mbm-block' },
          h('div', { className: 'mbm-label' }, t('params')),
          h(
            'div',
            { className: 'mbm-params' },
            h(
              'div',
              { className: 'mbm-field' },
              h('span', { title: t('testTypeFull') }, t('testType')),
              h(
                'div',
                { className: 'mbm-seg' },
                h(
                  'button',
                  { type: 'button', 'data-on': mode === 'speed' ? '1' : '0', onClick: () => setMode('speed') },
                  t('modeSpeed'),
                ),
                h(
                  'button',
                  { type: 'button', 'data-on': mode === 'cache' ? '1' : '0', onClick: () => setMode('cache') },
                  t('modeCache'),
                ),
                h(
                  'button',
                  { type: 'button', 'data-on': mode === 'both' ? '1' : '0', onClick: () => setMode('both') },
                  t('modeBoth'),
                ),
              ),
            ),
            h(
              'label',
              { className: 'mbm-field' },
              h('span', { title: t('runsFull') }, t('runs')),
              h('input', {
                type: 'number',
                min: 1,
                max: 20,
                value: runs,
                onChange: (event) => setRuns(Number(event.target.value) || 1),
              }),
            ),
            h(
              'label',
              { className: 'mbm-field' },
              h('span', { title: t('warmupFull') }, t('warmup')),
              h('input', {
                type: 'number',
                min: 0,
                max: 10,
                value: warmup,
                onChange: (event) => setWarmup(Number(event.target.value) || 0),
              }),
            ),
            h(
              'label',
              { className: 'mbm-field' },
              h('span', { title: t('maxTokensFull') }, t('maxTokens')),
              h('input', {
                type: 'number',
                min: 1,
                max: 4096,
                value: maxTokens,
                onChange: (event) => setMaxTokens(Number(event.target.value) || 1),
              }),
            ),
            h(
              'label',
              { className: 'mbm-field' },
              h('span', { title: t('contextFull') }, t('context')),
              h('input', {
                type: 'text',
                inputMode: 'text',
                className: 'mbm-field-text',
                value: contextText,
                placeholder: t('contextPlaceholder'),
                title: t('contextHint'),
                'data-bad': contextInvalid ? '1' : '0',
                onChange: (event) => setContextText(event.target.value),
              }),
            ),
            h(
              'label',
              { className: 'mbm-field' },
              h('span', { title: t('temperatureFull') }, t('temperature')),
              h('input', {
                type: 'number',
                step: '0.1',
                min: 0,
                max: 2,
                placeholder: t('temperatureAuto'),
                value: temperature,
                onChange: (event) => setTemperature(event.target.value),
              }),
            ),
          ),
        ),

        contextInvalid ? h('div', { className: 'mbm-note', 'data-kind': 'err' }, t('contextInvalid')) : null,

        // 操作
        h(
          'div',
          { className: 'mbm-actions' },
          running
            ? h('button', { type: 'button', className: 'mbm-btn', 'data-variant': 'danger', onClick: stop }, t('stop'))
            : h(
                'button',
                {
                  type: 'button',
                  className: 'mbm-btn',
                  'data-variant': 'primary',
                  disabled: noLlm || !activeProvider || !activeModel,
                  onClick: start,
                },
                t('start'),
              ),
          h('button', { type: 'button', className: 'mbm-btn', disabled: running, onClick: exportJson }, t('exportJson')),
          h('button', { type: 'button', className: 'mbm-btn', disabled: running, onClick: exportCsv }, t('exportCsv')),
          h('button', { type: 'button', className: 'mbm-btn', disabled: running, onClick: clearResults }, t('clear')),
        ),

        h('div', { className: 'mbm-status', 'data-kind': status.kind || '' }, status.text),
        running || live.chars > 0
          ? h(
              'div',
              { className: 'mbm-note' },
              `${t('liveStream', { n: live.chars })}${live.ttftMs === null ? '' : ` · ${t('ttft')} ${fmtSec(live.ttftMs)} ${t('sec')}`}`,
            )
          : null,

        // 指标卡
        h(
          'div',
          { className: 'mbm-cards' },
          h(
            'div',
            { className: 'mbm-card' },
            h('div', { className: 'mbm-card-k' }, t('ttft')),
            h(
              'div',
              { className: 'mbm-card-v' },
              summaryCards.ttft === null || summaryCards.ttft === undefined ? '—' : fmtSec(summaryCards.ttft),
              h('span', { className: 'mbm-card-u' }, t('sec')),
            ),
          ),
          h(
            'div',
            { className: 'mbm-card' },
            h('div', { className: 'mbm-card-k' }, t('tps')),
            h(
              'div',
              { className: 'mbm-card-v' },
              summaryCards.tps === null || summaryCards.tps === undefined ? '—' : fmt(summaryCards.tps, 1),
              h('span', { className: 'mbm-card-u' }, t('tpsUnit')),
            ),
          ),
          h(
            'div',
            { className: 'mbm-card' },
            h('div', { className: 'mbm-card-k' }, t('hitRate')),
            h(
              'div',
              { className: 'mbm-card-v' },
              summaryCards.hit === null || summaryCards.hit === undefined ? '—' : fmt(summaryCards.hit, 1),
              h('span', { className: 'mbm-card-u' }, '%'),
            ),
          ),
        ),

        summary && summary.note
          ? h('div', { className: 'mbm-note' }, `${t('summaryPrefix')}：${summary.note}`)
          : null,
        usageMissing ? h('div', { className: 'mbm-note' }, t('usageMissing')) : null,
        lastRow && lastRow.estimated ? h('div', { className: 'mbm-note' }, t('estimated')) : null,

        // 结果表
        h('div', { className: 'mbm-label' }, t('history')),
        h(
          'div',
          { className: 'mbm-tablewrap' },
          rows.length === 0
            ? h('div', { className: 'mbm-empty' }, t('historyEmpty'))
            : h(
                'table',
                { className: 'mbm-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', null, t('colIndex')),
                    h('th', null, t('colMode')),
                    h('th', null, t('colTtft')),
                    h('th', null, t('colOut')),
                    h('th', null, t('colTps')),
                    h('th', null, t('colTpot')),
                    h('th', null, t('colPrompt')),
                    h('th', null, t('colCache')),
                    h('th', null, t('colTotal')),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  rows.map((row, index) => {
                    const [hitText, hitKind] = hitTag(row.hitRate)
                    return h(
                      'tr',
                      { key: `${row.at ?? 0}-${row.mode ?? ''}-${index}`, title: row.error || row.model || '' },
                      h('td', null, String(rows.length - index)),
                      h('td', { 'data-mode': 'mode' }, row.mode ?? ''),
                      h('td', { className: row.ok ? '' : 'mbm-rowerr' }, fmtSec(row.ttftMs)),
                      h('td', null, fmtInt(row.outTokens)),
                      h(
                        'td',
                        {
                          className: row.ok ? '' : 'mbm-rowerr',
                          title: row.estimated ? t('estimated') : undefined,
                        },
                        fmt(row.estimated ? null : row.tps, 1),
                      ),
                      h(
                        'td',
                        { title: row.estimated ? t('estimated') : undefined },
                        fmt(row.estimated ? null : row.tpotMs, 1),
                      ),
                      h('td', null, fmtInt(row.promptTokens)),
                      h('td', { 'data-hit': hitKind }, hitText),
                      h('td', null, fmt(row.totalMs, 0)),
                    )
                  }),
                ),
              ),
        ),
        lastRow && lastRow.error
          ? h('div', { className: 'mbm-note', 'data-kind': 'err' }, `${t('colError')}：${lastRow.error}`)
          : null,
        h('div', { className: 'mbm-foot' }, t('footer')),
        h('div', { className: 'mbm-foot' }, t('cancelHint')),
      )
    }

    /* ------------------------------------------------------ 输入框旁的入口 */

    /**
     * composer 工具行里的那颗仪表盘：紧挨着模型选择器的左边。
     * 点它 → 带上「当前输入框选好的模型」打开测速台。
     */
    function BenchInlineButton(props) {
      const t = typeof props?.t === 'function' ? props.t : (key) => zh[key] ?? key
      const open = typeof props?.open === 'function' ? props.open : () => {}
      return h(
        'button',
        {
          type: 'button',
          className: 'mbm-inline-btn',
          title: t('openHere'),
          'aria-label': t('openHere'),
          onClick: open,
        },
        h(BenchIcon, null),
      )
    }

    /* ------------------------------------------------------------ apply */

    /** 需要的客户端服务：插槽注册表与本地化字典。 */
    const inject = ['slots', 'locale']

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-model-benchmark: dictionaries')
      ctx.effect(() => injectStyles(), 'dsh-model-benchmark: styles')
      // 参数基线提前问一次，面板打开时首帧就能用宿主的值。
      void loadPanelDefaults()

      const t = ctx.locale.bind(NS)

      // 右栏标签：依赖就绪才执行，服务下线时把登记的东西一起注销。
      ctx.inject(['sidebarRightTabs'], (injected) => {
        const tabs = (() => {
          try {
            return injected.get?.('sidebarRightTabs')
          } catch {
            return undefined
          }
        })()
        if (!tabs || typeof tabs.register !== 'function') return
        injected.effect(
          () =>
            tabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              priority: 'extension',
              title: () => t('tabTitle'),
              guide: [
                {
                  id: TAB_KIND,
                  order: 300,
                  title: () => t('tabTitle'),
                  description: () => t('tabGuide'),
                  icon: BenchIcon,
                },
              ],
            }),
          'dsh-model-benchmark: right sidebar tab',
        )
        // 服务就绪前点过按钮：标签已在册，把那次打开补上。
        if (pendingOpen) openBenchTab(injected)
      })

      // 右栏控制器：留着活引用，服务换实例或下线时跟着更新。
      ctx.inject(['sidebarRight'], (injected) => {
        const controller = readSidebarRight(injected) ?? null
        rightController = controller
        injected.effect(() => () => {
          if (rightController === controller) rightController = null
        })
        if (controller && pendingOpen) openBenchTab(injected)
        // 启动收起：宿主会把上一个会话展开着的右栏原样恢复，这里收回一次。
        if (controller) collapseRightbarOnStartup(injected, controller)
      })

      // 标签正文。
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: TAB_ID, order: 100, locale: NS, inject: () => ({ t }) },
          BenchPanel,
        ),
      )

      // 入口在 composer 工具行：order 900 落在这组末尾，视觉上紧贴模型选择器左侧。
      ctx.slots.inject('conversation.input.right', () => {
        try {
          return ctx.slots.register(
            {
              name: 'conversation.input.right',
              id: 'model-benchmark-open',
              order: 900,
              label: () => t('tabTitle'),
              locale: NS,
              inject: () => ({ t, open: () => openBenchForCurrentModel(ctx) }),
            },
            BenchInlineButton,
          )
        } catch (error) {
          console.warn('[dsh-model-benchmark] 输入框入口注册失败：', error?.message ?? error)
          return () => {}
        }
      })
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
