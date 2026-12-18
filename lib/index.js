/**
 * dsh-model-benchmark · 宿主半侧
 *
 * 职责只有三件事：
 *   1. 把宿主当前**已接入的接口（provider）与模型**问出来，交给浏览器半侧；
 *   2. 按请求跑一轮测速 / 缓存测试，把每一次调用的时间戳结算成指标；
 *   3. 把结果落盘，供面板重开时还能看到历史。
 *
 * 不自己发 HTTP 请求、不自己存密钥：模型调用一律走宿主 `ctx.llm`，
 * 用的是 DSH「设置 → 模型」里已经配好的 provider 与凭据。
 *
 * 口径见 docs/methodology.md（来源：model-benchmark/web/docs/CONCEPTS.md）。
 */

import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import {
  DEFAULTS,
  LIMITS,
  buildPlan,
  clampParams,
  computeRunRow,
  messageOf,
  sseFrame,
  summarize,
} from './core.js'

export const name = 'dsh-model-benchmark'

/** 版本号与 package.json 保持一致（面板脚注会显示）。 */
const packageJson = createRequire(import.meta.url)('../package.json')
export const VERSION = packageJson.version

/** 路由前缀。插件名即前缀，避免与别的插件撞车。 */
export const ROUTES = {
  health: '/api/dsh-model-benchmark/health',
  current: '/api/dsh-model-benchmark/current',
  targets: '/api/dsh-model-benchmark/targets',
  refresh: '/api/dsh-model-benchmark/refresh',
  run: '/api/dsh-model-benchmark/run',
  history: '/api/dsh-model-benchmark/history',
  historyClear: '/api/dsh-model-benchmark/history/clear',
}

/** 单个 provider 的模型发现超时：适配器可能真的去问一次远端 /models。 */
const DISCOVERY_TIMEOUT_MS = 8000

/** 清单缓存时长。用户点「刷新」会绕过它。 */
const TARGETS_TTL_MS = 5 * 60 * 1000

/** 请求体上限（自定义 prompt 也在里面）。 */
const MAX_BODY_BYTES = 1024 * 1024

/** 历史文件最多留多少行。 */
const DEFAULT_HISTORY_LIMIT = 500

/** SSE 心跳间隔：长 prefill 期间别让中间层把连接判死。 */
const HEARTBEAT_MS = 15000

/* ------------------------------------------------------------------ 配置 */

/** schemastery 解析不到时的兜底：插件页仍能改，值是普通对象。 */
const FALLBACK_CONFIG = {
  schema: { type: 'object', properties: {}, additionalProperties: true },
  validate(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { value }
      : { issues: [{ message: 'config must be an object' }] }
  },
}

/** 优先用 schemastery 描述配置（插件页表单更完整），拿不到就用兜底 schema。 */
async function loadConfigSchema() {
  try {
    const loaded = await import('@deepseek-ai/schemastery')
    const z = loaded?.default ?? loaded
    if (typeof z?.object === 'function') {
      return z.object({
        defaultRuns: z.number().default(DEFAULTS.runs),
        defaultWarmup: z.number().default(DEFAULTS.warmup),
        defaultMaxTokens: z.number().default(DEFAULTS.maxTokens),
        defaultContextTokens: z.number().default(DEFAULTS.contextTokens),
        historyLimit: z.number().default(DEFAULT_HISTORY_LIMIT),
        discoveryTimeoutMs: z.number().default(DISCOVERY_TIMEOUT_MS),
      })
    }
  } catch {
    /* 解析不到属正常情况（插件可能在精简 profile 里跑），静默用兜底 schema */
  }
  return FALLBACK_CONFIG
}

export const Config = await loadConfigSchema()

/** 把用户配置夹成运行时参数。 */
function resolveConfig(config) {
  const raw = config && typeof config === 'object' ? config : {}
  const int = (value, fallback, min, max) => {
    const n = Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.max(min, Math.min(max, Math.round(n)))
  }
  return {
    defaults: {
      runs: int(raw.defaultRuns, DEFAULTS.runs, 1, LIMITS.runs),
      warmup: int(raw.defaultWarmup, DEFAULTS.warmup, 0, LIMITS.warmup),
      maxTokens: int(raw.defaultMaxTokens, DEFAULTS.maxTokens, 1, LIMITS.maxTokens),
      contextTokens: int(raw.defaultContextTokens, DEFAULTS.contextTokens, 0, LIMITS.contextTokens),
      mode: DEFAULTS.mode,
      temperature: DEFAULTS.temperature,
      question: DEFAULTS.question,
    },
    historyLimit: int(raw.historyLimit, DEFAULT_HISTORY_LIMIT, 20, 5000),
    discoveryTimeoutMs: int(raw.discoveryTimeoutMs, DISCOVERY_TIMEOUT_MS, 1000, 60_000),
  }
}

/* ------------------------------------------------------------- HTTP 小工具 */

/** 只服务本机：远程地址与 Host 头都必须是回环。 */
function isLoopbackRequest(request) {
  const address = request?.socket?.remoteAddress
  const okAddress =
    address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || address === undefined
  if (!okAddress) return false
  const host = request?.headers?.host
  if (typeof host !== 'string') return true
  try {
    const hostname = new URL(`http://${host}`).hostname
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
  } catch {
    return false
  }
}

/**
 * 变更接口要求 `content-type: application/json`。
 *
 * 只挡回环挡不住「本机浏览器里打开的其他网页」：它们可以用 text/plain 发一个
 * 不触发预检的 POST，服务端照旧 JSON.parse 成功并开始烧 token。要求 JSON
 * 之后这类请求必然走预检，而本插件不发任何 CORS 头，请求在预检阶段就被挡下。
 */
function hasJsonContentType(request) {
  const header = request?.headers?.['content-type']
  if (typeof header !== 'string') return false
  return header.split(';')[0].trim().toLowerCase() === 'application/json'
}

/** 来源校验：Origin 必须是回环且端口与 Host 一致；`sec-fetch-site: cross-site` 直接拒。 */
function isSameOriginRequest(request) {
  const fetchSite = request?.headers?.['sec-fetch-site']
  if (typeof fetchSite === 'string' && fetchSite.toLowerCase() === 'cross-site') return false
  const origin = request?.headers?.origin
  if (typeof origin !== 'string' || origin.length === 0) return true
  let parsed
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  const hostname = parsed.hostname
  const okHost = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
  if (!okHost) return false
  const host = request?.headers?.host
  if (typeof host === 'string' && host.length > 0) {
    try {
      if (new URL(`http://${host}`).port !== parsed.port) return false
    } catch {
      return false
    }
  }
  return true
}

function writeJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead?.(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end?.(body)
}

function readJsonBody(request, limit = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        finish(undefined)
        request.destroy?.()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (chunks.length === 0) return finish({})
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        finish(undefined)
      }
    })
    request.on('aborted', () => finish(undefined))
    request.on('close', () => finish(undefined))
    request.on('error', () => finish(undefined))
  })
}

/** 统一的「这请求能不能进来」检查，返回错误响应体或 null。 */
function guardRequest(request, { method = 'GET', body = false } = {}) {
  if (!isLoopbackRequest(request)) return { status: 403, payload: { ok: false, error: '只接受本机请求' } }
  if ((request.method ?? 'GET').toUpperCase() !== method) {
    return { status: 405, payload: { ok: false, error: '方法不支持' } }
  }
  if (!isSameOriginRequest(request)) {
    return { status: 403, payload: { ok: false, error: '不接受跨源请求' } }
  }
  if (body) {
    if (!hasJsonContentType(request)) {
      return { status: 415, payload: { ok: false, error: 'content-type 必须是 application/json' } }
    }
  }
  return null
}

/* -------------------------------------------------------------- 接口清单 */

function cleanId(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return text.length > 0 && text.length <= 512 ? text : ''
}

/** 带超时的 `listModels`：适配器可能去问远端，慢的那一个不能拖垮整张清单。 */
async function listModelsWithTimeout(llm, provider, timeoutMs) {
  let timer
  try {
    const rows = await Promise.race([
      Promise.resolve().then(() => llm.listModels(provider)),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`列模型超时（${timeoutMs}ms）`)), timeoutMs)
      }),
    ])
    return Array.isArray(rows) ? rows : []
  } finally {
    clearTimeout(timer)
  }
}

/** 把一个 provider 的模型行规整成面板要的形状，按 id 去重。 */
function normalizeModels(provider, rows) {
  const seen = new Set()
  const models = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue
    if (row.provider && row.provider !== provider) continue
    const id = cleanId(row.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push({
      id,
      name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id,
      description: typeof row.description === 'string' ? row.description : '',
      inputModalities: Array.isArray(row.inputModalities) ? row.inputModalities.slice(0, 8) : [],
      badge: row.badge && typeof row.badge === 'object' ? row.badge : null,
    })
  }
  return models
}

/**
 * 问出「DSH 现在接了哪些接口、每个接口有哪些模型」。
 *
 * 三个来源合起来用：
 *   listProviders()            —— 已注册适配器（能真的发请求的）
 *   listConfigurableProviders()—— 声明过但可能未激活的目录项（只是给用户看见）
 *   listModels(provider)       —— 每个已注册 provider 的模型目录
 * 任何一步失败都只影响它自己，不连坐。
 */
async function collectTargets(ctx, { discoveryTimeoutMs }) {
  const llm = ctx.get?.('llm')
  if (!llm || typeof llm.listProviders !== 'function') {
    return { llm: false, fetchedAt: Date.now(), providers: [], modelCount: 0, warnings: ['宿主没有装载模型服务（llm）'] }
  }

  const warnings = []
  let registered = []
  try {
    const rows = llm.listProviders()
    if (Array.isArray(rows)) registered = rows
  } catch (error) {
    warnings.push(`读取接口目录失败：${messageOf(error)}`)
  }

  let configurable = []
  try {
    const rows = typeof llm.listConfigurableProviders === 'function' ? llm.listConfigurableProviders() : []
    if (Array.isArray(rows)) configurable = rows
  } catch (error) {
    warnings.push(`读取接口配置目录失败：${messageOf(error)}`)
  }

  const registeredIds = new Set()
  const groups = []
  for (const row of registered) {
    const id = cleanId(row?.id)
    if (!id || registeredIds.has(id)) continue
    registeredIds.add(id)
    groups.push({
      id,
      name: typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : id,
      registered: true,
      models: [],
      error: '',
    })
  }

  await Promise.all(
    groups.map(async (group) => {
      if (typeof llm.listModels !== 'function') {
        group.error = '这个宿主没有 listModels'
        return
      }
      try {
        const rows = await listModelsWithTimeout(llm, group.id, discoveryTimeoutMs)
        group.models = normalizeModels(group.id, rows)
        if (group.models.length === 0) group.error = '没有返回任何模型'
      } catch (error) {
        group.error = messageOf(error)
      }
    }),
  )

  // 只声明未注册的接口：列出来让用户知道「它存在，但当前不可发请求」。
  for (const entry of configurable) {
    const id = cleanId(entry?.provider ?? entry?.id)
    if (!id || registeredIds.has(id)) continue
    registeredIds.add(id)
    groups.push({
      id,
      name:
        typeof entry?.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim() : id,
      registered: false,
      models: [],
      error:
        typeof entry?.error === 'string' && entry.error ? entry.error : '未注册适配器，暂时不能发请求',
      settingsNs: typeof entry?.settingsNs === 'string' ? entry.settingsNs : '',
      defaultBaseURL: typeof entry?.defaultBaseURL === 'string' ? entry.defaultBaseURL : '',
    })
  }

  groups.sort((a, b) => {
    if (a.registered !== b.registered) return a.registered ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })

  return {
    llm: true,
    fetchedAt: Date.now(),
    providers: groups,
    modelCount: groups.reduce((sum, group) => sum + group.models.length, 0),
    warnings,
  }
}

/* ---------------------------------------------------------------- 历史 */

function storageDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'storages', 'dsh-model-benchmark')
}

function historyPath() {
  return path.join(storageDir(), 'runs.json')
}

async function readHistory(limit) {
  try {
    const raw = await fsp.readFile(historyPath(), 'utf8')
    const parsed = JSON.parse(raw)
    const rows = Array.isArray(parsed?.rows) ? parsed.rows : []
    return rows.filter((row) => row && typeof row === 'object' && !Array.isArray(row)).slice(-limit)
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    // 坏文件不阻塞面板：rename 留档，按空历史继续。
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      await fsp.rename(historyPath(), `${historyPath()}.bak-${stamp}`)
    } catch {
      /* 留档失败也不影响读 */
    }
    return []
  }
}

async function writeHistory(rows, limit) {
  const dir = storageDir()
  await fsp.mkdir(dir, { recursive: true })
  const payload = JSON.stringify({ version: 1, rows: rows.slice(-limit) }, null, 2)
  const tmp = `${historyPath()}.tmp`
  await fsp.writeFile(tmp, payload, 'utf8')
  await fsp.rename(tmp, historyPath())
}

/* ---------------------------------------------------------------- 测速 */

/** 一次模型调用的计时与结算。 */
async function runOnce(llm, params, step, signal, onProgress) {
  const startedAt = performance.now()
  let tFirst = null
  let tLast = null
  let deltas = 0
  let chars = 0
  let usage = null
  let finishKind = null
  let failure = null
  let errorText = ''
  let lastReport = 0

  const messages = [{ role: 'user', content: [{ type: 'text', text: step.prompt }] }]
  const options = {
    provider: params.provider,
    model: params.model,
    messages,
    maxTokens: step.maxTokens,
    signal,
  }
  if (params.temperature !== null && params.temperature !== undefined) options.temperature = params.temperature

  try {
    for await (const chunk of llm.stream(options)) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
        const text = chunk.text
        if (typeof text !== 'string' || text.length === 0) continue
        const now = performance.now()
        if (tFirst === null) tFirst = now
        tLast = now
        chars += text.length
        if (chunk.type === 'text-delta') deltas += 1
        if (onProgress && now - lastReport > 120) {
          lastReport = now
          onProgress({ chars, ttftMs: tFirst === null ? null : tFirst - startedAt })
        }
        continue
      }
      if (chunk.type === 'usage') {
        usage = chunk.usage ?? null
        continue
      }
      if (chunk.type === 'finish') {
        finishKind = chunk.reason?.kind ?? null
        if (finishKind === 'error') failure = chunk.reason?.failure ?? null
        if (finishKind === 'aborted') failure = null
      }
    }
  } catch (error) {
    if (!signal?.aborted) errorText = messageOf(error)
  }

  const endedAt = performance.now()
  const row = computeRunRow({
    t0: startedAt,
    tFirst,
    tLast,
    tEnd: endedAt,
    deltas,
    usage,
    failure,
    finish: finishKind,
    error: errorText,
  })
  return {
    ...row,
    mode: step.mode,
    label: step.label,
    phase: step.phase === 'cache' ? 'cache' : 'speed',
    warm: step.warm === true,
    promptChars: step.promptChars,
    chars,
    at: Date.now(),
  }
}

/**
 * `/run` 的 SSE 主体。
 *
 * 一轮只允许一个：面板重复点「开始」直接 409，绝不悄悄跑两轮烧 token。
 * 浏览器断开（切标签、关面板）就 abort 上游，不留下悬挂的流。
 */
async function handleRun(ctx, settings, deps, request, response) {
  const guard = guardRequest(request, { method: 'POST', body: true })
  if (guard) return writeJson(response, guard.status, guard.payload)

  if (deps.running) {
    return writeJson(response, 409, { ok: false, error: '已有一轮测速在进行，先停下它' })
  }
  deps.running = true

  let started = false
  let closed = false
  let controller = null
  let onClose = null
  let beat = null
  let send = () => {}
  try {
    const body = await readJsonBody(request)
    if (body === undefined) {
      return writeJson(response, 400, { ok: false, error: '请求体不是合法 JSON' })
    }
    const params = clampParams(body, settings.defaults)
    if (!params.provider) return writeJson(response, 400, { ok: false, error: '先选一个接口（provider）' })
    if (!params.model) return writeJson(response, 400, { ok: false, error: '先选一个模型' })

    const llm = ctx.get?.('llm')
    if (!llm || typeof llm.stream !== 'function') {
      return writeJson(response, 503, { ok: false, error: '宿主没有装载模型服务（llm）' })
    }

    const plan = buildPlan(params)
    controller = new AbortController()
    response.writeHead?.(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    started = true
    response.flushHeaders?.()
    response.socket?.setNoDelay?.(true)

    onClose = () => {
      closed = true
      controller.abort(new Error('客户端已断开'))
    }
    response.on?.('close', onClose)

    send = (payload) => {
      if (closed || response.writableEnded) return
      try {
        response.write(sseFrame(payload))
      } catch {
        closed = true
      }
    }
    beat = setInterval(() => {
      if (closed || response.writableEnded) return
      try {
        response.write(': ping\n\n')
      } catch {
        closed = true
      }
    }, HEARTBEAT_MS)
    beat.unref?.()

    const rows = []
    send({
      type: 'plan',
      provider: params.provider,
      model: params.model,
      mode: params.mode,
      steps: plan.map((step) => ({ index: step.index, label: step.label, mode: step.mode, promptChars: step.promptChars })),
    })

    for (const step of plan) {
      if (controller.signal.aborted) break
      send({ type: 'step', index: step.index, label: step.label, mode: step.mode })
      const row = await runOnce(llm, params, step, controller.signal, (progress) =>
        send({ type: 'delta', index: step.index, chars: progress.chars, ttftMs: progress.ttftMs }),
      )
      if (controller.signal.aborted && !row.ok && !row.error) break
      const enriched = { ...row, provider: params.provider, model: params.model }
      rows.push(enriched)
      send({ type: 'row', row: enriched })

      // 每出一行就落盘：中途崩了也不丢已经测到的数据。
      try {
        const existing = await readHistory(settings.historyLimit)
        await writeHistory([...existing, enriched], settings.historyLimit)
      } catch (error) {
        send({ type: 'warn', message: `结果落盘失败：${messageOf(error)}` })
      }
    }

    if (controller.signal.aborted) {
      send({ type: 'summary', aborted: true, note: '已中断，已测到的行仍然有效' })
    } else {
      const summary = summarize(params.mode, rows)
      send({ type: 'summary', ...summary })
    }
  } catch (error) {
    if (started) {
      send({ type: 'error', message: messageOf(error) })
    } else {
      try {
        writeJson(response, 500, { ok: false, error: messageOf(error) })
      } catch {
        /* 响应头已发出或连接已断开 */
      }
    }
  } finally {
    if (beat !== null) clearInterval(beat)
    if (started) {
      if (onClose !== null) response.off?.('close', onClose)
      send({ type: 'done', at: Date.now() })
      if (!response.writableEnded) {
        try {
          response.end()
        } catch {
          /* 连接已断开 */
        }
      }
    }
    deps.running = false
  }
}

/* ------------------------------------------------------------ 当前选择 */

/**
 * 读「输入框右下角那个模型选择」当前选的是谁。
 *
 * 浏览器半侧拿不到模型选择状态，宿主侧 `agentDefaultModel` 就是它的数据源
 * （那个选择器改的就是这份默认选择）。各版本结构可能不同，所以按几种形状
 * 防御性取值；取不到就返回 null，面板照常打开，只是不带预设。
 */
function readCurrentSelection(ctx) {
  const service = (() => {
    try {
      return ctx.get?.('agentDefaultModel')
    } catch {
      return undefined
    }
  })()
  if (!service || typeof service.currentSelection !== 'function') return null

  let raw
  try {
    raw = service.currentSelection()
  } catch {
    return null
  }

  const clean = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '')
  const pick = (value, depth = 0, inheritedProvider = '') => {
    if (!value || typeof value !== 'object' || depth > 3) return null
    const provider = clean(value.provider) || clean(value.providerId) || inheritedProvider
    const model = clean(value.model) || clean(value.modelId) || clean(value.id)
    if (provider && model) return { provider, model }
    if (provider && value.model && typeof value.model === 'object') {
      const nested = pick(value.model, depth + 1, provider)
      if (nested) return nested
    }
    for (const key of ['selection', 'selected', 'current', 'llm', 'value', 'model']) {
      const child = value[key]
      if (child && typeof child === 'object') {
        const hit = pick(child, depth + 1, provider)
        if (hit) return hit
      }
    }
    return null
  }

  return pick(raw)
}

/* ---------------------------------------------------------------- apply */

/**
 * 注册宿主侧的一切。
 *
 * `llm` 用 `ctx.get` 取（不声明硬依赖）：没有模型服务的 profile 里插件照样装得上，
 * 只是面板会明说「宿主未装载模型服务」。`webServer` 是硬依赖，缺了就没有面板可看。
 */
export function apply(ctx, config) {
  const settings = resolveConfig(config)
  const deps = { running: false, targetsCache: null }

  const log = (() => {
    try {
      if (typeof ctx.logger === 'function') return ctx.logger(name)
      return ctx.logger
    } catch {
      return undefined
    }
  })()

  ctx.inject(['webServer'], (scope) => {
    const register = (routePath, handler, label) => {
      scope.effect(() => scope.webServer.register({ kind: 'exact', path: routePath, handler }), `${name}: ${label}`)
    }

    register(ROUTES.health, (request, response) => {
      const guard = guardRequest(request, { method: 'GET' })
      if (guard) return writeJson(response, guard.status, guard.payload)
      const llm = ctx.get?.('llm')
      writeJson(response, 200, {
        ok: true,
        version: VERSION,
        llm: !!llm && typeof llm.stream === 'function',
        running: deps.running,
        defaults: settings.defaults,
      })
    }, 'health')

    register(ROUTES.current, (request, response) => {
      const guard = guardRequest(request, { method: 'GET' })
      if (guard) return writeJson(response, guard.status, guard.payload)
      writeJson(response, 200, { ok: true, selection: readCurrentSelection(ctx) })
    }, 'current selection')

    const serveTargets = async (request, response, { force }) => {
      const guard = guardRequest(request, { method: force ? 'POST' : 'GET' })
      if (guard) return writeJson(response, guard.status, guard.payload)
      const llm = ctx.get?.('llm')
      const identity = llm?.[Symbol.for('cordis.original')] ?? llm
      const cache = deps.targetsCache
      const fresh = cache && cache.llm === identity && Date.now() - cache.at < TARGETS_TTL_MS
      if (!force && fresh) {
        return writeJson(response, 200, { ok: true, cache: 'hit', ...cache.data })
      }
      try {
        const data = await collectTargets(ctx, settings)
        deps.targetsCache = { at: Date.now(), llm: identity, data }
        return writeJson(response, 200, { ok: true, cache: 'miss', ...data })
      } catch (error) {
        log?.warn?.('采集接口清单失败：' + messageOf(error))
        return writeJson(response, 500, { ok: false, error: messageOf(error) })
      }
    }

    register(ROUTES.targets, (request, response) => serveTargets(request, response, { force: false }), 'targets')
    register(ROUTES.refresh, (request, response) => serveTargets(request, response, { force: true }), 'refresh')

    register(ROUTES.run, (request, response) => handleRun(ctx, settings, deps, request, response), 'run')

    register(ROUTES.history, async (request, response) => {
      const guard = guardRequest(request, { method: 'GET' })
      if (guard) return writeJson(response, guard.status, guard.payload)
      const rows = await readHistory(settings.historyLimit)
      return writeJson(response, 200, { ok: true, rows })
    }, 'history')

    register(ROUTES.historyClear, async (request, response) => {
      const guard = guardRequest(request, { method: 'POST', body: true })
      if (guard) return writeJson(response, guard.status, guard.payload)
      if (deps.running) return writeJson(response, 409, { ok: false, error: '测速进行中，先停下来再清空' })
      try {
        await writeHistory([], settings.historyLimit)
        return writeJson(response, 200, { ok: true })
      } catch (error) {
        return writeJson(response, 500, { ok: false, error: messageOf(error) })
      }
    }, 'history clear')

    log?.info?.(`模型测速面板已就绪：${ROUTES.targets}`)
  })
}
