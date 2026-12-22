/**
 * dsh-model-benchmark · 纯计算内核
 *
 * 这里只放「不碰 cordis、不碰网络、不碰磁盘」的纯函数，宿主半侧与回归脚本
 * （scripts/smoke.mjs）共用同一份实现，保证测出来的数在两边口径一致。
 *
 * 口径唯一来源：docs/methodology.md（上游来源：model-benchmark/web/docs/CONCEPTS.md）
 *   TTFT = 发出请求 → 第一个非空内容增量（content 或 reasoning）
 *   TPS  = (输出token数 - 1) / (最后一个token时刻 - 第一个token时刻)
 *   TPOT = 上式倒数
 *   命中率 = 命中token数 / 本次prompt token数 × 100%
 */

/** 参数默认值，宿主 Config 的基线。浏览器面板的初始值在 `lib/client.js` 的 `PANEL_DEFAULTS`，回归脚本逐项比对。 */
export const DEFAULTS = {
  mode: 'speed',
  runs: 3,
  warmup: 1,
  maxTokens: 128,
  /** null = 不传 temperature，交给适配器/模型自己的默认值（更不容易被拒）。 */
  temperature: null,
  contextTokens: 0,
  question: '用三句话解释什么是流式推理。',
}

/** 参数硬边界。越界的输入一律夹到边界内，绝不因为用户手滑把请求撑爆。 */
export const LIMITS = {
  runs: 20,
  warmup: 10,
  maxTokens: 4096,
  contextTokens: 200_000,
  promptChars: 400_000,
  idChars: 512,
  labelChars: 120,
  /** 「整段一次性到达」的判定阈值：首尾增量间隔 ≤ 这个值就认为解码窗口不可分辨。 */
  instantWindowMs: 0.2,
  /** 计时器分辨率级的窗口：相邻增量的时间戳差小到 1~2ms，同样无法当作解码耗时。 */
  burstWindowMs: 2,
}

/** 撑上下文用的底句；每行另带唯一行号与整段固定的随机 tag。 */
const FILLER = '这是一段用来把上下文撑长的填充文字，用于检验前缀缓存是否生效。'

/** 缓存测试里「换尾部」用的第二种问法。 */
const CACHE_QUESTION = '用一句话说明上面那段文字里反复出现的编号是什么。'

/** 缓存测试里换尾部之后的问法。 */
const CACHE_TAIL_QUESTION = '换个问法：上面那些行的段落编号，请原样重复一次。'

/** 速度测试默认输出上限：只为测速，不需要长回答。 */
const CACHE_MAX_TOKENS = 16

/** 随机 tag：让「换前缀对照」真的是另一段前缀。 */
function randomTag() {
  return Math.random().toString(36).slice(2, 10)
}

/**
 * 按「约等于多少个 token」造一段中文前缀。
 *
 * 中文大致 1 token ≈ 1.4 字符，所以按 1.4 倍字符数取够，误差落在几行之内，
 * 对「前缀能不能命中」这件事没有影响。
 */
export function makePrefix(tokens, tag) {
  const unit = FILLER
  const lines = []
  let size = 0
  const need = Math.round(Math.max(0, Number(tokens) || 0) * 1.4)
  let i = 0
  while (size < need) {
    i++
    const line = `第${i}行，段落编号${tag}：${unit}`
    lines.push(line)
    size += line.length
  }
  return lines.join('\n')
}

/** 中位数：过滤掉 null/undefined/NaN，空数组给 null。 */
export function median(values) {
  const list = (Array.isArray(values) ? values : [])
    .filter((v) => v !== null && v !== undefined && !Number.isNaN(v))
    .sort((a, b) => a - b)
  if (list.length === 0) return null
  const mid = Math.floor(list.length / 2)
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2
}

/**
 * 把「上下文填充量」的输入文本解析成 token 数。
 *
 * 认的单位（大小写都不挑）：
 *   不带单位  → token 本身，`4000` = 4000 token
 *   k / K / 千 → ×1000
 *   w / W / 万 → ×10000（中文习惯，1w = 1 万 token）
 *   m / M / 百万 → ×1,000,000
 * 允许小数（`0.5k` = 500），允许空格与千分位逗号（`1,500`）。
 * 解析不出来返回 null——调用方决定是报错还是按 0 处理，这里不猜。
 */
export function parseContextText(text) {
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
  const tokens = Math.round(value * scale)
  return Math.max(0, Math.min(LIMITS.contextTokens, tokens))
}

/** 把任意错误摊平成一句人话。 */export function messageOf(error) {
  if (!error) return ''
  if (typeof error === 'string') return error
  const parts = []
  let cur = error
  while (cur && parts.length < 3) {
    const text = typeof cur.message === 'string' ? cur.message : ''
    if (text && !parts.includes(text)) parts.push(text)
    cur = cur.cause
  }
  return parts.join(' / ') || String(error)
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function clampText(value, maxChars) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return text.length > maxChars ? text.slice(0, maxChars) : text
}

/**
 * 把 HTTP 请求体夹成一份可信参数。
 *
 * 所有字段都可能来自浏览器，一律当不可信输入：类型不对就用默认值，
 * 越界就夹边界，超长就截断。返回的对象可以直接喂给 buildPlan / runOnce。
 */
export function clampParams(body, defaults = DEFAULTS) {
  const input = body && typeof body === 'object' ? body : {}
  const base = { ...DEFAULTS, ...(defaults && typeof defaults === 'object' ? defaults : {}) }
  const mode = input.mode === 'cache' ? 'cache' : input.mode === 'both' ? 'both' : 'speed'
  const temperatureRaw = input.temperature === undefined ? base.temperature : input.temperature
  let temperature = null
  if (temperatureRaw !== null && temperatureRaw !== undefined && temperatureRaw !== '') {
    const n = Number(temperatureRaw)
    if (Number.isFinite(n)) temperature = Math.max(0, Math.min(2, n))
  }
  return {
    provider: clampText(input.provider, LIMITS.idChars),
    model: clampText(input.model, LIMITS.idChars),
    mode,
    runs: clampInt(input.runs === undefined ? base.runs : input.runs, DEFAULTS.runs, 1, LIMITS.runs),
    warmup: clampInt(input.warmup === undefined ? base.warmup : input.warmup, DEFAULTS.warmup, 0, LIMITS.warmup),
    maxTokens: clampInt(
      input.maxTokens === undefined ? base.maxTokens : input.maxTokens,
      DEFAULTS.maxTokens,
      1,
      LIMITS.maxTokens,
    ),
    temperature,
    contextTokens: clampInt(
      input.contextTokens === undefined ? base.contextTokens : input.contextTokens,
      DEFAULTS.contextTokens,
      0,
      LIMITS.contextTokens,
    ),
    question: clampText(input.question === undefined ? base.question : input.question, 4000) || DEFAULTS.question,
    label: clampText(input.label, LIMITS.labelChars),
  }
}

/**
 * 排出一轮测试的步骤表。
 *
 * 各模式的步骤：
 *   speed —— 预热 N 次 + 测量 M 次，全部用同一条 prompt；
 *   cache —— 冷启动 → 原样重放 ×M → 换尾部 A/B → 换前缀对照。
 *   both  —— 两段顺序拼接；缓存段用独立的随机 tag，冷启动不继承测速段的前缀缓存。
 * warm=true 的步骤只用来把模型/连接焐热，结果不进汇总。
 */
export function buildPlan(params) {
  const runs = clampInt(params?.runs, DEFAULTS.runs, 1, LIMITS.runs)
  const warmup = clampInt(params?.warmup, DEFAULTS.warmup, 0, LIMITS.warmup)
  const maxTokens = clampInt(params?.maxTokens, DEFAULTS.maxTokens, 1, LIMITS.maxTokens)
  const question = clampText(params?.question, 4000) || DEFAULTS.question
  const contextTokens = clampInt(params?.contextTokens, 0, 0, LIMITS.contextTokens)
  const mode = params?.mode === 'cache' ? 'cache' : params?.mode === 'both' ? 'both' : 'speed'
  const tag = params?.tag || randomTag()
  const cacheTag = mode === 'both' ? params?.cacheTag || randomTag() : tag

  const speedSteps = () => {
    const basePrompt = contextTokens > 0 ? `${makePrefix(contextTokens, tag)}\n\n${question}` : question
    const steps = []
    for (let i = 0; i < warmup; i++) {
      steps.push({ mode: '预热', warm: true, label: `预热 ${i + 1}/${warmup}`, prompt: basePrompt })
    }
    for (let i = 0; i < runs; i++) {
      steps.push({ mode: '测速', warm: false, label: `测量 ${i + 1}/${runs}`, prompt: basePrompt })
    }
    return steps.map((step) => ({ ...step, phase: 'speed', maxTokens, promptChars: step.prompt.length }))
  }

  const cacheSteps = () => {
    const prefixTokens = Math.max(2000, contextTokens || 4000)
    const prefix = makePrefix(prefixTokens, cacheTag)
    const full = `${prefix}\n\n${CACHE_QUESTION}`
    const tailPrompt = `${prefix}\n\n${CACHE_TAIL_QUESTION}`
    const controlPrefix = makePrefix(prefixTokens, params?.controlTag || randomTag())
    const control = `${controlPrefix}\n\n${CACHE_QUESTION}`
    const steps = [
      { mode: '冷启动', warm: false, prompt: full },
      ...Array.from({ length: runs }, (_, i) => ({ mode: `原样重放 ${i + 1}`, warm: false, prompt: full })),
      { mode: '换尾部 A', warm: false, prompt: tailPrompt },
      { mode: '换尾部 B', warm: false, prompt: tailPrompt },
      { mode: '换前缀对照', warm: false, prompt: control },
    ]
    return steps.map((step) => ({
      ...step,
      phase: 'cache',
      maxTokens: Math.min(maxTokens, CACHE_MAX_TOKENS),
      promptChars: step.prompt.length,
    }))
  }

  // 「两个都测」：先测速（含预热），再接着跑一遍缓存测试。
  const raw = mode === 'cache' ? cacheSteps() : mode === 'both' ? [...speedSteps(), ...cacheSteps()] : speedSteps()

  return raw.map((step, index) => ({
    index,
    mode: step.mode,
    label: step.label,
    warm: step.warm,
    phase: step.phase,
    prompt: step.prompt,
    maxTokens: step.maxTokens,
    promptChars: step.promptChars,
  }))
}

/**
 * 一次调用的结算。
 *
 * 入参全部是时间戳毫秒（performance.now 口径）与适配器给回的统计，
 * 这里只做算术，不做任何 I/O。
 */
export function computeRunRow(input) {
  const {
    t0 = null,
    tFirst = null,
    tLast = null,
    tEnd = null,
    deltas = 0,
    usage = null,
    failure = null,
    finish = null,
    error = '',
  } = input || {}

  const outputFromUsage = usage && typeof usage.outputTokens === 'number' ? usage.outputTokens : null
  const outTokens = outputFromUsage !== null ? outputFromUsage : Math.max(0, Number(deltas) || 0)
  const rawInput =
    usage && typeof usage.inputTokens === 'number' && Number.isFinite(usage.inputTokens) ? usage.inputTokens : null
  const hit =
    usage && typeof usage.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens)
      ? usage.cacheReadTokens
      : null
  const cacheWrite =
    usage && typeof usage.cacheWriteTokens === 'number' && Number.isFinite(usage.cacheWriteTokens)
      ? usage.cacheWriteTokens
      : null

  /**
   * prompt token 总数。DSH 的 TokenUsage 计数互斥：`inputTokens` 只含未缓存输入，
   * 缓存命中与写入分别记在 `cacheReadTokens` / `cacheWriteTokens`。
   * 口径见 docs/methodology.md（单一事实来源）。
   */
  const promptParts = [rawInput, hit, cacheWrite].filter((value) => value !== null)
  const promptTokens = promptParts.length > 0 ? promptParts.reduce((sum, value) => sum + value, 0) : null
  const hitRate = hit !== null && promptTokens !== null && promptTokens > 0 ? (100 * hit) / promptTokens : null

  const spreadMs =
    tFirst !== null && tLast !== null && Number.isFinite(tFirst) && Number.isFinite(tLast)
      ? tLast - tFirst
      : null
  /** 首尾增量落在计时器分辨不出的窗口内：整段到达或突发到达。 */
  const instant = spreadMs !== null && spreadMs <= LIMITS.instantWindowMs
  const bursty = outTokens > 1 && spreadMs !== null && spreadMs > 0 && spreadMs <= LIMITS.burstWindowMs
  const estimated = instant || bursty

  const row = {
    ok: false,
    ttftMs: tFirst !== null && t0 !== null ? tFirst - t0 : null,
    totalMs: tEnd !== null && t0 !== null ? tEnd - t0 : null,
    outTokens,
    tps: null,
    tpotMs: null,
    estimated,
    promptTokens,
    uncachedInputTokens: rawInput,
    hit,
    cacheWriteTokens: cacheWrite,
    hitRate,
    deltas: Math.max(0, Number(deltas) || 0),
    finish,
    error: '',
  }

  if (error) {
    row.error = String(error)
    return row
  }
  if (finish === 'error' && failure) {
    const code = failure.code ? `${failure.code}` : ''
    const message = failure.message || '模型返回了错误终止块'
    row.error = code ? `${message}（${code}）` : message
    return row
  }
  if (row.ttftMs === null) {
    row.error = '没有收到任何内容增量'
    return row
  }

  if (!estimated && outTokens > 1 && spreadMs !== null && spreadMs > 0) {
    row.tps = (outTokens - 1) / (spreadMs / 1000)
    row.tpotMs = spreadMs / (outTokens - 1)
  }
  row.ok = true
  return row
}

/**
 * 一轮跑完之后的汇总。
 *
 * speed：只取测量行（warm=false）的 TTFT / TPS 中位数；
 * cache：命中率取「原样重放」的中位数（冷启动与对照组不计入，见 docs/methodology.md），
 *        再顺带判断「换尾部」是不是还能命中，用来区分前缀切片与整段哈希。
 */
export function summarize(mode, rows) {
  const list = Array.isArray(rows) ? rows : []
  const good = list.filter((row) => row && row.ok)
  const measured = good.filter((row) => !row.warm)
  /** 只汇总可测样本：estimated 行即使带有历史数值也不参与中位数。 */
  const tpsOf = (sampleRows) =>
    median(
      sampleRows
        .filter((row) => row && row.ok && !row.estimated && Number.isFinite(row.tps))
        .map((row) => row.tps),
    )
  const unmeasurableNote = '有样本整段一次性到达，生成速度不可测（TTFT 含整段等待）'

  // 「两个都测」：两段各自汇总，指标卡取测速段的 TTFT/TPS + 缓存段的命中率。
  if (mode === 'both') {
    const speed = summarize('speed', list.filter((row) => row && row.phase === 'speed'))
    const cache = summarize('cache', list.filter((row) => row && row.phase === 'cache'))
    const notes = []
    if (speed.ttftMs !== null) {
      notes.push(
        `测速段：首字 ${sec(speed.ttftMs)} s` +
          (speed.tps === null ? '' : `、${round1(speed.tps)} tok/s`),
      )
    }
    if (speed.note) notes.push(speed.note)
    if (cache.note) notes.push(cache.note)
    return {
      ttftMs: speed.ttftMs ?? cache.ttftMs,
      tps: speed.tps ?? cache.tps,
      hitRate: cache.hitRate,
      reportsCache: cache.reportsCache === true,
      failed: list.filter((row) => row && !row.ok).length,
      note: notes.join('；'),
    }
  }

  if (mode === 'cache') {
    const replay = list.filter((row) => typeof row.mode === 'string' && row.mode.startsWith('原样重放'))
    const tailA = list.find((row) => row.mode === '换尾部 A')
    const tailB = list.find((row) => row.mode === '换尾部 B')
    const control = list.find((row) => row.mode === '换前缀对照')
    /**
     * 这个接口只要有一行报了命中字段，就说明它会上报；那么「没报」的那些行
     * 等价于「这次没读到缓存」。只有整轮都没人报字段时，才判定为「算不出来」。
     */
    const reportsCache = good.some((row) => row.hit !== null && row.hit !== undefined)
    const effectiveRate = (row) => {
      if (!row || !row.ok) return null
      if (row.hitRate !== null && row.hitRate !== undefined) return row.hitRate
      return reportsCache ? 0 : null
    }
    const hitRate = median(replay.map((row) => effectiveRate(row)))
    const cold = list.find((row) => row.mode === '冷启动')
    const notes = []
    const replayTtft = median(replay.filter((row) => row.ok).map((row) => row.ttftMs))
    if (hitRate !== null) notes.push(`原样重放命中 ${round1(hitRate)}%`)
    if (cold && cold.ok && cold.ttftMs !== null && replayTtft !== null) {
      notes.push(`首字 ${sec(cold.ttftMs)} → ${sec(replayTtft)} s`)
    }
    const tailARate = effectiveRate(tailA)
    const tailBRate = effectiveRate(tailB)
    if (tailA && tailB && tailARate !== null && tailBRate !== null) {
      if (tailARate >= 50) notes.push('换尾部仍命中，是按前缀切片')
      else if (tailBRate >= 50) notes.push('换尾部首打不中、再打才中，缓存键更像整段哈希')
    }
    if (control && effectiveRate(control) === 0) notes.push('换前缀回到 0%，对照组正常')
    if (hitRate === null) {
      notes.push(
        replay.some((row) => row.ok)
          ? '这个接口没有上报缓存字段，命中率算不出来'
          : '没有成功的原样重放样本，命中率算不出来',
      )
    }
    if (good.some((row) => row.estimated)) notes.push(unmeasurableNote)
    return {
      ttftMs: replayTtft,
      tps: tpsOf(replay),
      hitRate,
      reportsCache,
      failed: list.length - good.length,
      note: notes.join('；'),
    }
  }

  const ttftMs = median(measured.map((row) => row.ttftMs))
  const tps = tpsOf(measured)
  const notes = []
  if (measured.some((row) => row.estimated)) notes.push(unmeasurableNote)
  return {
    ttftMs,
    tps,
    hitRate: median(measured.map((row) => row.hitRate)),
    failed: list.length - good.length,
    note: notes.join('；'),
  }
}

function round1(value) {
  return Math.round(value * 10) / 10
}

/** 毫秒 → 秒的展示串，固定一位小数。 */
function sec(ms) {
  return (Number(ms) / 1000).toFixed(1)
}

/** SSE 的一帧。JSON 里不会出现裸换行，所以 data: 单行是安全的。 */
export function sseFrame(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`
}
