#!/usr/bin/env node
/**
 * dsh-model-benchmark 回归脚本
 *
 * 不启动 DSH、不连网：用假 ctx / 假 llm / 假 req-res 把宿主半侧的
 * 清单聚合、守卫、SSE 帧、指标算术与落盘跑一遍。任何一条断言失败即退出码 1。
 *
 *   node scripts/smoke.mjs
 */

import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'

/* 先把 DSH_HOME 指到临时目录，别碰真实的 ~/.dsh */
const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-model-benchmark-smoke-'))
process.env.DSH_HOME = tmpHome

const core = await import('../lib/core.js')
const host = await import('../lib/index.js')
const pkg = JSON.parse(await fsp.readFile(new URL('../package.json', import.meta.url), 'utf8'))

let passed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL ${name}\n       ${error?.message ?? error}`)
  }
}

async function testAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`  FAIL ${name}\n       ${error?.message ?? error}`)
  }
}

/* ------------------------------------------------------------ 假 req/res */

function makeReq({ method = 'GET', headers = {}, url = '/', body, remoteAddress = '127.0.0.1' } = {}) {
  const req = new Readable({ read() {} })
  req.method = method
  req.headers = headers
  req.url = url
  req.socket = { remoteAddress }
  if (body !== undefined) req.push(typeof body === 'string' ? body : JSON.stringify(body))
  req.push(null)
  return req
}

function makeRes() {
  const res = new EventEmitter()
  const chunks = []
  res.status = 0
  res.headers = {}
  res.writableEnded = false
  res.writeHead = (status, headers) => {
    res.status = status
    Object.assign(res.headers, headers ?? {})
  }
  res.flushHeaders = () => {}
  res.write = (chunk) => {
    chunks.push(String(chunk))
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) chunks.push(String(chunk))
    res.writableEnded = true
  }
  res.socket = { setNoDelay() {} }
  res.text = () => chunks.join('')
  res.json = () => JSON.parse(res.text())
  res.frames = () =>
    res
      .text()
      .split('\n\n')
      .map((frame) => frame.trim())
      .filter((frame) => frame.startsWith('data:'))
      .map((frame) => JSON.parse(frame.slice(5).trim()))
  return res
}

/* ------------------------------------------------------------ 假 ctx/llm */

function makeLlm(behaviour = {}) {
  const providers = behaviour.providers ?? [
    { id: 'alpha', name: 'Alpha' },
    { id: 'beta', name: 'Beta' },
  ]
  return {
    listProviders: () => providers,
    listConfigurableProviders: () =>
      behaviour.configurable ?? [{ provider: 'gamma', displayName: 'Gamma', settingsNs: 'gamma', declared: false }],
    async listModels(provider) {
      if (behaviour.failProviders?.includes(provider)) throw new Error(`boom:${provider}`)
      const models = behaviour.models?.[provider]
      if (models) return models
      return [
        { provider, id: `${provider}-small`, name: 'Small', inputModalities: ['text'] },
        { provider, id: `${provider}-big`, name: 'Big' },
      ]
    },
    async *stream(options) {
      if (behaviour.streamError) throw new Error(behaviour.streamError)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: '流式' }
      await new Promise((resolve) => setTimeout(resolve, 2))
      yield { type: 'text-delta', index: 0, text: '推理' }
      yield { type: 'usage', usage: { inputTokens: 24, outputTokens: 2, cacheReadTokens: 6 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      void options
    },
  }
}

function makeCtx(llm) {
  const routes = new Map()
  const disposers = []
  const webServer = {
    register(route) {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  }
  const ctx = {
    get(key) {
      if (key === 'llm') return llm
      if (key === 'webServer') return webServer
      return undefined
    },
    inject(deps, callback) {
      if (!deps.includes('webServer')) return
      callback({
        webServer,
        effect(fn) {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
        },
      })
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    logger: () => ({ info() {}, warn() {} }),
  }
  return { ctx, routes, disposers }
}

/* ================================================================ 测试 */

console.log('\ndsh-model-benchmark smoke\n')

console.log('core:')

test('makePrefix 按 1.4 字/token 造够长度', () => {
  const text = core.makePrefix(1000, 'tag1')
  assert.ok(text.includes('段落编号tag1'), '前缀里应带 tag')
  const lines = text.split('\n')
  assert.ok(lines.length > 10, `行数应该够多，实际 ${lines.length}`)
  assert.ok(text.length >= 1400, `长度应 ≥ 1400，实际 ${text.length}`)
})

test('median 处理奇偶与脏数据', () => {
  assert.equal(core.median([1, 2, 3]), 2)
  assert.equal(core.median([3, 1, 2, 4]), 2.5)
  assert.equal(core.median([]), null)
  assert.equal(core.median([null, 5, undefined, Number.NaN]), 5)
})

test('buildPlan speed：预热 + 测量，标签正确', () => {
  const steps = core.buildPlan({ mode: 'speed', runs: 2, warmup: 1, maxTokens: 64, question: 'q' })
  assert.deepEqual(
    steps.map((step) => step.label),
    ['预热 1/1', '测量 1/2', '测量 2/2'],
  )
  assert.deepEqual(
    steps.map((step) => step.warm),
    [true, false, false],
  )
  assert.equal(steps[0].maxTokens, 64)
})

test('buildPlan speed：撑上下文时 prompt 变长且带随机 tag', () => {
  const plain = core.buildPlan({ mode: 'speed', runs: 1, warmup: 0, contextTokens: 0, question: 'q' })[0]
  const padded = core.buildPlan({ mode: 'speed', runs: 1, warmup: 0, contextTokens: 4000, question: 'q' })[0]
  assert.equal(plain.prompt, 'q')
  assert.ok(padded.prompt.length > 4000, `应撑到 4000 字以上，实际 ${padded.prompt.length}`)
})

test('buildPlan cache：冷启动 → 重放 → 换尾部 → 换前缀，输出上限夹到 16', () => {
  const steps = core.buildPlan({ mode: 'cache', runs: 2, maxTokens: 128 })
  assert.deepEqual(
    steps.map((step) => step.mode),
    ['冷启动', '原样重放 1', '原样重放 2', '换尾部 A', '换尾部 B', '换前缀对照'],
  )
  assert.ok(steps.every((step) => step.maxTokens === 16))
  assert.equal(steps[0].prompt, steps[1].prompt, '原样重放必须与冷启动同一条 prompt')
  assert.notEqual(steps[5].prompt, steps[0].prompt, '换前缀对照必须换掉前缀')
})

test('buildPlan both：先测速段再缓存段，两段都带 phase', () => {
  const steps = core.buildPlan({ mode: 'both', runs: 2, warmup: 1, maxTokens: 128 })
  const phases = steps.map((step) => step.phase)
  assert.deepEqual(phases, ['speed', 'speed', 'speed', 'cache', 'cache', 'cache', 'cache', 'cache', 'cache'])
  assert.deepEqual(
    steps.map((step) => step.mode),
    ['预热', '测速', '测速', '冷启动', '原样重放 1', '原样重放 2', '换尾部 A', '换尾部 B', '换前缀对照'],
  )
  assert.equal(steps[0].maxTokens, 128, '测速段用面板给的上限')
  assert.equal(steps[3].maxTokens, 16, '缓存段固定 16')
})

test('buildPlan both：缓存段用独立 tag，冷启动不继承测速段的预热', () => {
  const steps = core.buildPlan({
    mode: 'both',
    runs: 1,
    warmup: 1,
    maxTokens: 64,
    contextTokens: 4000,
    question: 'q',
    tag: 'speed-tag',
    cacheTag: 'cache-tag',
  })
  assert.match(steps[0].prompt, /段落编号speed-tag/)
  assert.match(steps[2].prompt, /段落编号cache-tag/)
  assert.notEqual(steps[0].prompt, steps[2].prompt)
  assert.equal(steps[2].prompt, steps[3].prompt, '缓存段冷启动必须与重放同一条 prompt')
})

test('summarize both：TTFT/TPS 取测速段，命中率取缓存段', () => {
  const summary = core.summarize('both', [
    { ok: true, warm: true, phase: 'speed', mode: '预热', ttftMs: 900, tps: 90 },
    { ok: true, warm: false, phase: 'speed', mode: '测速', ttftMs: 300, tps: 120 },
    { ok: true, warm: false, phase: 'speed', mode: '测速', ttftMs: 500, tps: 160 },
    { ok: true, warm: false, phase: 'cache', mode: '冷启动', ttftMs: 800, hit: null, hitRate: null },
    { ok: true, warm: false, phase: 'cache', mode: '原样重放 1', ttftMs: 200, hit: 900, hitRate: 90 },
    { ok: true, warm: false, phase: 'cache', mode: '换前缀对照', ttftMs: 700, hit: null, hitRate: null },
  ])
  assert.equal(summary.ttftMs, 400)
  assert.equal(summary.tps, 140)
  assert.equal(summary.hitRate, 90)
  assert.match(summary.note, /测速段/)
})

test('parseContextText 认 token / k / 千 / w / 万 / M 与小数、千分位', () => {
  assert.equal(core.parseContextText('4000'), 4000)
  assert.equal(core.parseContextText(' 4k '), 4000)
  assert.equal(core.parseContextText('4K'), 4000)
  assert.equal(core.parseContextText('4千'), 4000)
  assert.equal(core.parseContextText('1w'), 10_000)
  assert.equal(core.parseContextText('1万'), 10_000)
  assert.equal(core.parseContextText('0.5k'), 500)
  assert.equal(core.parseContextText('1,500'), 1500)
  assert.equal(core.parseContextText('0.4M'), 200_000, '超过上限夹到 200k')
  assert.equal(core.parseContextText('40万'), 200_000)
  assert.equal(core.parseContextText('200k'), 200_000)
  assert.equal(core.parseContextText('0'), 0)
  assert.equal(core.parseContextText(''), null)
  assert.equal(core.parseContextText('abc'), null)
  assert.equal(core.parseContextText('4kb'), null)
  assert.equal(core.parseContextText('4 k'), 4000, '中间有空格也算')
})

test('clampParams 夹住越界与脏输入', () => {
  const params = core.clampParams(
    { provider: '  alpha  ', model: 'm', mode: 'nope', runs: 999, warmup: -3, maxTokens: 999999, temperature: '3.5' },
    {},
  )
  assert.equal(params.provider, 'alpha')
  assert.equal(params.mode, 'speed')
  assert.equal(params.runs, core.LIMITS.runs)
  assert.equal(params.warmup, 0)
  assert.equal(params.maxTokens, core.LIMITS.maxTokens)
  assert.equal(params.temperature, 2)
  assert.equal(core.clampParams({ temperature: '' }, {}).temperature, null)
})

test('computeRunRow：TTFT / TPS / TPOT / 命中率', () => {
  const row = core.computeRunRow({
    t0: 1000,
    tFirst: 1200,
    tLast: 1800,
    tEnd: 1850,
    deltas: 101,
    usage: { inputTokens: 200, outputTokens: 101, cacheReadTokens: 800 },
    finish: 'stop',
  })
  assert.equal(row.ok, true)
  assert.equal(row.ttftMs, 200)
  assert.equal(row.totalMs, 850)
  assert.equal(row.outTokens, 101)
  assert.ok(Math.abs(row.tps - 100 / 0.6) < 1e-9, `tps=${row.tps}`)
  assert.ok(Math.abs(row.tpotMs - 6) < 1e-9, `tpot=${row.tpotMs}`)
  assert.equal(row.hitRate, 80)
  assert.equal(row.estimated, false)
})

test('computeRunRow：prompt 总数是互斥三段之和，命中率不超 100%', () => {
  const row = core.computeRunRow({
    t0: 0,
    tFirst: 100,
    tLast: 400,
    tEnd: 410,
    deltas: 133,
    usage: { inputTokens: 91, outputTokens: 133, cacheReadTokens: 3328, cacheWriteTokens: 0 },
  })
  assert.equal(row.promptTokens, 3419, '分母应是 inputTokens + cacheReadTokens + cacheWriteTokens')
  assert.ok(Math.abs(row.hitRate - (100 * 3328) / 3419) < 1e-9, `hitRate=${row.hitRate}`)
  assert.ok(row.hitRate <= 100, '命中率不可能超过 100%')
})

test('computeRunRow：冷启动写入、重放命中与未命中输入都计入分母', () => {
  const base = { t0: 0, tFirst: 100, tLast: 400, tEnd: 410, deltas: 100, finish: 'stop' }
  const cold = core.computeRunRow({
    ...base,
    usage: { inputTokens: 2000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 2000 },
  })
  assert.equal(cold.promptTokens, 4000)
  assert.equal(cold.hitRate, 0)

  const replay = core.computeRunRow({
    ...base,
    usage: { inputTokens: 2000, outputTokens: 100, cacheReadTokens: 2000, cacheWriteTokens: 0 },
  })
  assert.equal(replay.uncachedInputTokens, 2000)
  assert.equal(replay.promptTokens, 4000)
  assert.equal(replay.hitRate, 50)

  const highHit = core.computeRunRow({
    ...base,
    usage: { inputTokens: 400, outputTokens: 100, cacheReadTokens: 3600 },
  })
  assert.equal(highHit.promptTokens, 4000)
  assert.equal(highHit.hitRate, 90)
})

test('computeRunRow：增量挤在 1~2ms 内不估算速度', () => {
  const row = core.computeRunRow({
    t0: 0,
    tFirst: 2482,
    tLast: 2483,
    tEnd: 2739,
    deltas: 30,
    usage: { inputTokens: 3419, outputTokens: 120 },
  })
  assert.equal(row.ok, true)
  assert.equal(row.estimated, true)
  assert.equal(row.tps, null)
  assert.equal(row.tpotMs, null)
  assert.equal(row.ttftMs, 2482)
  assert.equal(row.totalMs, 2739)
  assert.equal(row.outTokens, 120)
  assert.equal(row.error, '')
})

test('computeRunRow：整段一次性到达保留指标但不估算速度', () => {
  const row = core.computeRunRow({
    t0: 0,
    tFirst: 300,
    tLast: 300.05,
    tEnd: 500,
    deltas: 3,
    usage: { inputTokens: 10, outputTokens: 3 },
  })
  assert.equal(row.ok, true)
  assert.equal(row.estimated, true)
  assert.equal(row.tps, null)
  assert.equal(row.tpotMs, null)
  assert.equal(row.ttftMs, 300)
  assert.equal(row.totalMs, 500)
  assert.equal(row.outTokens, 3)
  assert.equal(row.hitRate, null)
})

test('computeRunRow：58919 tok/s 假值样本的速度为 null', () => {
  const row = core.computeRunRow({
    t0: 0,
    tFirst: 3011.7023,
    tLast: 3011.8,
    tEnd: 3016.2,
    deltas: 3,
    usage: { inputTokens: 3419, outputTokens: 266 },
    finish: 'stop',
  })
  assert.equal(row.ok, true)
  assert.equal(row.estimated, true)
  assert.equal(row.tps, null)
  assert.equal(row.tpotMs, null)
  assert.equal(row.outTokens, 266)
  assert.equal(row.deltas, 3)
  assert.ok(Math.abs(row.ttftMs - 3011.7023) < 1e-9)
  assert.ok(Math.abs(row.totalMs - 3016.2) < 1e-9)
})

test('computeRunRow：错误终止块与异常都落成错误行', () => {
  const failed = core.computeRunRow({
    t0: 0,
    tFirst: 100,
    tLast: 200,
    tEnd: 210,
    finish: 'error',
    failure: { code: 'PROVIDER_AUTH', message: '无效的 key' },
  })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /无效的 key/)
  assert.match(failed.error, /PROVIDER_AUTH/)

  const thrown = core.computeRunRow({ t0: 0, error: '连接被重置' })
  assert.equal(thrown.ok, false)
  assert.equal(thrown.error, '连接被重置')
})

test('summarize：speed 只取测量行中位数', () => {
  const summary = core.summarize('speed', [
    { ok: true, warm: true, ttftMs: 9999, tps: 9999 },
    { ok: true, warm: false, ttftMs: 200, tps: 100 },
    { ok: true, warm: false, ttftMs: 400, tps: 200 },
    { ok: false, warm: false, ttftMs: null, tps: null, error: 'x' },
  ])
  assert.equal(summary.ttftMs, 300)
  assert.equal(summary.tps, 150)
  assert.equal(summary.failed, 1)
})

test('summarize：全部 estimated 时 TPS 为 null 并说明不可测', () => {
  const summary = core.summarize('speed', [
    { ok: true, warm: false, estimated: true, ttftMs: 3011.7, totalMs: 3016.2, tps: null, tpotMs: null },
    { ok: true, warm: false, estimated: true, ttftMs: 2800, totalMs: 2900, tps: null, tpotMs: null },
    { ok: false, warm: false, estimated: false, ttftMs: null, tps: null, error: 'x' },
  ])
  assert.equal(summary.tps, null)
  assert.ok(Math.abs(summary.ttftMs - 2905.85) < 1e-9)
  assert.match(summary.note, /整段一次性到达/)
  assert.match(summary.note, /生成速度不可测/)
  assert.match(summary.note, /TTFT 含整段等待/)
})

test('summarize：TPS 中位数只取可测样本，带数值的 estimated 行也剔除', () => {
  const summary = core.summarize('speed', [
    { ok: true, warm: true, estimated: false, ttftMs: 9999, tps: 9999 },
    { ok: true, warm: false, estimated: false, ttftMs: 200, tps: 100 },
    { ok: true, warm: false, estimated: true, ttftMs: 300, tps: 58919 },
    { ok: true, warm: false, estimated: false, ttftMs: 400, tps: 200 },
  ])
  assert.equal(summary.tps, 150)
  assert.match(summary.note, /生成速度不可测/)
})

test('summarize：cache 回放与 both 测速段剔除 estimated 行并提示', () => {
  const cache = core.summarize('cache', [
    { ok: true, mode: '冷启动', ttftMs: 800, hitRate: 0 },
    { ok: true, mode: '原样重放 1', ttftMs: 200, hitRate: 90, estimated: false, tps: 100 },
    { ok: true, mode: '原样重放 2', ttftMs: 300, hitRate: 90, estimated: true, tps: 58919 },
    { ok: true, mode: '原样重放 3', ttftMs: 250, hitRate: 90, estimated: false, tps: 200 },
  ])
  assert.equal(cache.hitRate, 90)
  assert.equal(cache.tps, 150)
  assert.match(cache.note, /生成速度不可测/)
  assert.match(cache.note, /TTFT 含整段等待/)

  const cacheOnlyEstimated = core.summarize('cache', [
    { ok: true, mode: '原样重放 1', ttftMs: 200, hitRate: 90, estimated: true, tps: 58919 },
  ])
  assert.equal(cacheOnlyEstimated.tps, null)
  assert.match(cacheOnlyEstimated.note, /生成速度不可测/)

  const both = core.summarize('both', [
    { ok: true, warm: false, phase: 'speed', mode: '测速', ttftMs: 400, estimated: false, tps: 100 },
    { ok: true, warm: false, phase: 'speed', mode: '测速', ttftMs: 300, estimated: true, tps: 58919 },
    { ok: true, warm: false, phase: 'speed', mode: '测速', ttftMs: 350, estimated: false, tps: 200 },
    { ok: true, warm: false, phase: 'cache', mode: '原样重放 1', ttftMs: 200, hitRate: 90, estimated: true, tps: 58919 },
  ])
  assert.equal(both.tps, 150)
  assert.match(both.note, /生成速度不可测/)
  assert.match(both.note, /TTFT 含整段等待/)
})

test('summarize：cache 命中率取重放中位数并给结论', () => {
  const summary = core.summarize('cache', [
    { ok: true, mode: '冷启动', ttftMs: 900, hitRate: 0 },
    { ok: true, mode: '原样重放 1', ttftMs: 200, hitRate: 90 },
    { ok: true, mode: '原样重放 2', ttftMs: 300, hitRate: 70 },
    { ok: true, mode: '换尾部 A', ttftMs: 250, hitRate: 80 },
    { ok: true, mode: '换尾部 B', ttftMs: 250, hitRate: 80 },
    { ok: true, mode: '换前缀对照', ttftMs: 880, hitRate: 0 },
  ])
  assert.equal(summary.hitRate, 80)
  assert.match(summary.note, /原样重放命中 80/)
  assert.match(summary.note, /前缀切片/)
  assert.match(summary.note, /对照组正常/)
})

test('summarize：接口只在命中时上报字段，null 行按 0 参与判断', () => {
  const summary = core.summarize('cache', [
    { ok: true, mode: '冷启动', ttftMs: 1560, hit: null, hitRate: null },
    { ok: true, mode: '原样重放 1', ttftMs: 1155, hit: 3328, hitRate: 97.3 },
    { ok: true, mode: '原样重放 2', ttftMs: 1301, hit: 3328, hitRate: 97.3 },
    { ok: true, mode: '换尾部 A', ttftMs: 825, hit: null, hitRate: null },
    { ok: true, mode: '换尾部 B', ttftMs: 791, hit: 3328, hitRate: 97.2 },
    { ok: true, mode: '换前缀对照', ttftMs: 1303, hit: null, hitRate: null },
  ])
  assert.equal(summary.hitRate, 97.3)
  assert.equal(summary.reportsCache, true)
  assert.match(summary.note, /首打不中、再打才中/)
  assert.match(summary.note, /对照组正常/)
  assert.doesNotMatch(summary.note, /算不出来/)
})

test('summarize：接口不上报缓存字段时明说算不出来', () => {
  const summary = core.summarize('cache', [{ ok: true, mode: '原样重放 1', hitRate: null }])
  assert.equal(summary.hitRate, null)
  assert.match(summary.note, /没有上报缓存字段/)
})

test('summarize：成功重放未报命中字段但接口会上报时按 0 计', () => {
  const summary = core.summarize('cache', [
    { ok: true, mode: '冷启动', hit: 0, hitRate: 0, ttftMs: 900 },
    { ok: true, mode: '原样重放 1', hit: null, hitRate: null, ttftMs: 200 },
  ])
  assert.equal(summary.hitRate, 0)
  assert.match(summary.note, /原样重放命中 0/)
})

test('summarize：失败行不计作命中 0，也不据此下结论', () => {
  const summary = core.summarize('cache', [
    { ok: true, mode: '冷启动', hit: 0, hitRate: 0, ttftMs: 900, tps: 1 },
    { ok: false, mode: '原样重放 1', hit: null, hitRate: null, error: 'boom' },
    { ok: false, mode: '换尾部 A', hit: null, hitRate: null, error: 'boom' },
    { ok: true, mode: '换尾部 B', hit: 900, hitRate: 90, ttftMs: 200, tps: 1 },
    { ok: false, mode: '换前缀对照', hit: null, hitRate: null, error: 'boom' },
  ])
  assert.equal(summary.hitRate, null)
  assert.match(summary.note, /没有成功的原样重放样本/)
  assert.doesNotMatch(summary.note, /没有上报缓存字段/)
  assert.doesNotMatch(summary.note, /前缀切片|整段哈希|对照组正常/)
})

test('sseFrame 是可解析的单行 data 帧', () => {
  const frame = core.sseFrame({ type: 'row', row: { text: '多行\n内容' } })
  assert.ok(frame.startsWith('data: '))
  assert.ok(frame.endsWith('\n\n'))
  const parsed = JSON.parse(frame.slice(6).trim())
  assert.equal(parsed.row.text, '多行\n内容')
})

console.log('\nhost:')

await testAsync('版本号与 package.json 一致', async () => {
  assert.equal(host.VERSION, pkg.version)
})

await testAsync('apply 注册了全部路由', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})
  const expected = Object.values(host.ROUTES).sort()
  assert.deepEqual([...routes.keys()].sort(), expected)
})

await testAsync('/health 报告 llm 可用', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})
  const res = makeRes()
  await routes.get(host.ROUTES.health)(makeReq(), res)
  assert.equal(res.status, 200)
  assert.equal(res.json().ok, true)
  assert.equal(res.json().llm, true)
  assert.deepEqual(
    res.json().defaults,
    {
      runs: core.DEFAULTS.runs,
      warmup: core.DEFAULTS.warmup,
      maxTokens: core.DEFAULTS.maxTokens,
      contextTokens: core.DEFAULTS.contextTokens,
      mode: core.DEFAULTS.mode,
      temperature: core.DEFAULTS.temperature,
      question: core.DEFAULTS.question,
    },
    '未配置时应下发 core.DEFAULTS 的基线',
  )
})

await testAsync('/health 下发的基线跟着 Config 的 default* 变', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, { defaultRuns: 7, defaultWarmup: 2, defaultMaxTokens: 256, defaultContextTokens: 4000 })
  const res = makeRes()
  await routes.get(host.ROUTES.health)(makeReq(), res)
  const defaults = res.json().defaults
  assert.equal(defaults.runs, 7)
  assert.equal(defaults.warmup, 2)
  assert.equal(defaults.maxTokens, 256)
  assert.equal(defaults.contextTokens, 4000)
})

await testAsync('/current 读出输入框当前选中的模型', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})

  const withoutService = makeRes()
  await routes.get(host.ROUTES.current)(makeReq(), withoutService)
  assert.equal(withoutService.json().ok, true)
  assert.equal(withoutService.json().selection, null, '没有该服务时返回 null，不报错')

  const baseGet = ctx.get
  ctx.get = (key) =>
    key === 'agentDefaultModel'
      ? { currentSelection: () => ({ selection: { provider: 'workbuddy', model: 'cn:hy4flash-free' } }) }
      : baseGet(key)

  const res = makeRes()
  await routes.get(host.ROUTES.current)(makeReq(), res)
  assert.deepEqual(res.json().selection, { provider: 'workbuddy', model: 'cn:hy4flash-free' })
})

await testAsync('/targets 聚合已注册接口 + 未注册目录项，单接口失败不连坐', async () => {
  const llm = makeLlm({ failProviders: ['beta'] })
  const { ctx, routes } = makeCtx(llm)
  host.apply(ctx, {})
  const res = makeRes()
  await routes.get(host.ROUTES.targets)(makeReq(), res)
  const data = res.json()
  assert.equal(res.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.llm, true)
  const byId = Object.fromEntries(data.providers.map((group) => [group.id, group]))
  assert.equal(byId.alpha.registered, true)
  assert.equal(byId.alpha.models.length, 2)
  assert.equal(byId.alpha.models[0].id, 'alpha-small')
  assert.equal(byId.beta.registered, true)
  assert.equal(byId.beta.models.length, 0)
  assert.match(byId.beta.error, /boom:beta/)
  assert.equal(byId.gamma.registered, false)
  assert.equal(data.providers[0].registered, true, '已注册的接口排在前面')
  assert.equal(data.modelCount, 2)
})

await testAsync('/targets 命中缓存，/refresh 绕过缓存', async () => {
  let calls = 0
  const llm = makeLlm()
  const counted = {
    ...llm,
    listModels(provider) {
      calls += 1
      return llm.listModels(provider)
    },
  }
  const { ctx, routes } = makeCtx(counted)
  host.apply(ctx, {})
  await routes.get(host.ROUTES.targets)(makeReq(), makeRes())
  const afterFirst = calls
  const cached = makeRes()
  await routes.get(host.ROUTES.targets)(makeReq(), cached)
  assert.equal(cached.json().cache, 'hit')
  assert.equal(calls, afterFirst, '命中缓存时不应再问模型')
  const refreshed = makeRes()
  await routes.get(host.ROUTES.refresh)(
    makeReq({ method: 'POST', headers: { 'content-type': 'application/json' }, body: {} }),
    refreshed,
  )
  assert.equal(refreshed.json().cache, 'miss')
  assert.ok(calls > afterFirst, '强制刷新必须重新问模型')
})

await testAsync('非本机请求一律 403', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})
  const res = makeRes()
  await routes.get(host.ROUTES.targets)(makeReq({ remoteAddress: '10.0.0.8' }), res)
  assert.equal(res.status, 403)
  assert.equal(res.json().ok, false)
})

await testAsync('跨源 GET 与带外站 Origin 的请求一律 403', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})

  const crossSite = makeRes()
  await routes.get(host.ROUTES.targets)(makeReq({ headers: { 'sec-fetch-site': 'cross-site' } }), crossSite)
  assert.equal(crossSite.status, 403)

  const badOrigin = makeRes()
  await routes.get(host.ROUTES.history)(makeReq({ headers: { origin: 'https://evil.example' } }), badOrigin)
  assert.equal(badOrigin.status, 403)
})

await testAsync('/run 的守卫：方法、content-type、跨源', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})
  const run = routes.get(host.ROUTES.run)

  const wrongMethod = makeRes()
  await run(makeReq({ method: 'GET' }), wrongMethod)
  assert.equal(wrongMethod.status, 405)

  const wrongType = makeRes()
  await run(makeReq({ method: 'POST', headers: { 'content-type': 'text/plain' }, body: {} }), wrongType)
  assert.equal(wrongType.status, 415)

  const crossSite = makeRes()
  await run(
    makeReq({
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
      body: {},
    }),
    crossSite,
  )
  assert.equal(crossSite.status, 403)
})

await testAsync('/run 缺少 provider 时 400，宿主没有 llm 时 503', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})
  const missing = makeRes()
  await routes.get(host.ROUTES.run)(
    makeReq({ method: 'POST', headers: { 'content-type': 'application/json' }, body: { model: 'm' } }),
    missing,
  )
  assert.equal(missing.status, 400)

  const { ctx: bareCtx, routes: bareRoutes } = makeCtx(undefined)
  host.apply(bareCtx, {})
  const res = makeRes()
  await bareRoutes.get(host.ROUTES.run)(
    makeReq({ method: 'POST', headers: { 'content-type': 'application/json' }, body: { provider: 'a', model: 'm' } }),
    res,
  )
  assert.equal(res.status, 503)
})

await testAsync('/run 正常跑完：SSE 帧齐全、结算成 ok 行、落盘可读', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})
  const res = makeRes()
  await routes.get(host.ROUTES.run)(
    makeReq({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { provider: 'alpha', model: 'alpha-small', mode: 'speed', runs: 1, warmup: 0, maxTokens: 32 },
    }),
    res,
  )
  assert.equal(res.status, 200)
  assert.match(res.headers['content-type'], /text\/event-stream/)
  const frames = res.frames()
  const types = frames.map((frame) => frame.type)
  assert.deepEqual(types, ['plan', 'step', 'row', 'summary', 'done'])
  const row = frames.find((frame) => frame.type === 'row').row
  assert.equal(row.ok, true)
  assert.ok(row.ttftMs > 0, `ttft 应 > 0，实际 ${row.ttftMs}`)
  assert.equal(row.outTokens, 2)
  assert.equal(row.hitRate, 20)
  const summary = frames.find((frame) => frame.type === 'summary')
  assert.ok(summary.ttftMs > 0)

  const history = makeRes()
  await routes.get(host.ROUTES.history)(makeReq(), history)
  const rows = history.json().rows
  assert.equal(rows.length, 1)
  assert.equal(rows[0].provider, 'alpha')

  const cleared = makeRes()
  await routes.get(host.ROUTES.historyClear)(
    makeReq({ method: 'POST', headers: { 'content-type': 'application/json' }, body: {} }),
    cleared,
  )
  assert.equal(cleared.json().ok, true)
  const afterClear = makeRes()
  await routes.get(host.ROUTES.history)(makeReq(), afterClear)
  assert.equal(afterClear.json().rows.length, 0)
})

await testAsync('/run 按互斥三段结算 prompt 总数，冷启动写入与重放命中都不丢', async () => {
  const base = makeLlm()
  const usages = [
    { inputTokens: 700, outputTokens: 16, cacheWriteTokens: 300 },
    { inputTokens: 700, outputTokens: 16, cacheReadTokens: 300 },
    { inputTokens: 700, outputTokens: 16, cacheReadTokens: 300 },
    { inputTokens: 700, outputTokens: 16, cacheReadTokens: 300 },
    { inputTokens: 50, outputTokens: 16 },
  ]
  let call = 0
  const llm = {
    ...base,
    async *stream() {
      const usage = usages[call++] ?? usages[usages.length - 1]
      yield { type: 'text-delta', index: 0, text: '甲' }
      await new Promise((resolve) => setTimeout(resolve, 3))
      yield { type: 'text-delta', index: 0, text: '乙' }
      yield { type: 'usage', usage }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const { ctx, routes } = makeCtx(llm)
  host.apply(ctx, {})
  const res = makeRes()
  await routes.get(host.ROUTES.run)(
    makeReq({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { provider: 'alpha', model: 'alpha-small', mode: 'cache', runs: 1, warmup: 0 },
    }),
    res,
  )
  const rows = res.frames().filter((frame) => frame.type === 'row').map((frame) => frame.row)
  assert.equal(rows[0].mode, '冷启动')
  assert.equal(rows[0].promptTokens, 1000)
  assert.equal(rows[1].mode, '原样重放 1')
  assert.equal(rows[1].promptTokens, 1000, '分母应把未命中输入与命中分别相加')
  assert.equal(rows[1].hitRate, 30)
  assert.equal(rows[4].mode, '换前缀对照')
  assert.equal(rows[4].promptTokens, 50)
})

await testAsync('/run 上游异常变成错误行，一轮不会挂掉', async () => {
  const { ctx, routes } = makeCtx(makeLlm({ streamError: '上游 500' }))
  host.apply(ctx, {})
  const res = makeRes()
  await routes.get(host.ROUTES.run)(
    makeReq({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { provider: 'alpha', model: 'alpha-small', mode: 'speed', runs: 1, warmup: 0 },
    }),
    res,
  )
  const row = res.frames().find((frame) => frame.type === 'row').row
  assert.equal(row.ok, false)
  assert.match(row.error, /上游 500/)
  assert.ok(res.frames().some((frame) => frame.type === 'done'))
})

await testAsync('并发第二轮直接 409', async () => {
  const llm = makeLlm()
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const slow = {
    ...llm,
    async *stream(options) {
      await gate
      yield* llm.stream(options)
    },
  }
  const { ctx, routes } = makeCtx(slow)
  host.apply(ctx, {})
  const run = routes.get(host.ROUTES.run)
  const makeBody = () =>
    makeReq({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { provider: 'alpha', model: 'alpha-small', mode: 'speed', runs: 1, warmup: 0 },
    })

  const first = makeRes()
  const pending = run(makeBody(), first)
  await new Promise((resolve) => setTimeout(resolve, 20))

  const second = makeRes()
  await run(makeBody(), second)
  assert.equal(second.status, 409)

  // 收尾：让第一轮跑完，别留悬挂的 promise
  release()
  await pending
  assert.ok(first.frames().some((frame) => frame.type === 'done'))
})

await testAsync('/run 读取请求体期间就占住运行位，清空历史也被挡下', async () => {
  const { ctx, routes } = makeCtx(makeLlm())
  host.apply(ctx, {})
  const run = routes.get(host.ROUTES.run)

  const slowReq = new Readable({ read() {} })
  slowReq.method = 'POST'
  slowReq.headers = { 'content-type': 'application/json' }
  slowReq.url = '/'
  slowReq.socket = { remoteAddress: '127.0.0.1' }
  const first = makeRes()
  const pending = run(slowReq, first)

  const second = makeRes()
  await run(
    makeReq({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { provider: 'alpha', model: 'alpha-small', mode: 'speed', runs: 1, warmup: 0 },
    }),
    second,
  )
  assert.equal(second.status, 409, '第一轮还在收请求体时第二轮也必须被拒绝')

  const cleared = makeRes()
  await routes.get(host.ROUTES.historyClear)(
    makeReq({ method: 'POST', headers: { 'content-type': 'application/json' }, body: {} }),
    cleared,
  )
  assert.equal(cleared.status, 409, '运行期间的清空请求应被拒绝')

  slowReq.push(JSON.stringify({ provider: 'alpha', model: 'alpha-small', mode: 'speed', runs: 1, warmup: 0 }))
  slowReq.push(null)
  await pending
  assert.equal(first.status, 200)
  assert.ok(first.frames().some((frame) => frame.type === 'done'))
})

await testAsync('客户端断开时 abort 上游并结束响应', async () => {
  const llm = makeLlm()
  let aborted = false
  const hanging = {
    ...llm,
    async *stream(options) {
      yield { type: 'text-delta', index: 0, text: '开头' }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 5000)
        options.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          aborted = true
          reject(new Error('aborted'))
        })
      })
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const { ctx, routes } = makeCtx(hanging)
  host.apply(ctx, {})
  const res = makeRes()
  const pending = routes.get(host.ROUTES.run)(
    makeReq({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { provider: 'alpha', model: 'alpha-small', mode: 'speed', runs: 3, warmup: 0 },
    }),
    res,
  )
  await new Promise((resolve) => setTimeout(resolve, 30))
  res.emit('close')
  await pending
  assert.equal(aborted, true, '面板断开后应 abort 上游')
  assert.equal(res.writableEnded, true)
})

console.log('\nclient:')

const clientSource = (await fsp.readFile(new URL('../lib/client.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')

/** 极简 React 替身：只要能把无 JSX 的元素树搭出来就够了。 */
function makeReactShim(bag = []) {
  let hookIndex = 0
  const refs = []
  return {
    reset() {
      hookIndex = 0
    },
    useRefCount() {
      return refs.length
    },
    api: {
      createElement(type, props, ...children) {
        return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
      },
      useState(initial) {
        const index = hookIndex++
        const value = index in bag ? bag[index] : typeof initial === 'function' ? initial() : initial
        return [value, (next) => { bag[index] = typeof next === 'function' ? next(value) : next }]
      },
      useEffect() {},
      useMemo(fn) {
        return fn()
      },
      useCallback(fn) {
        return fn
      },
      useRef(value) {
        const ref = { current: value }
        refs.push(ref)
        return ref
      },
    },
  }
}

/** 把元素树里的文本全部收集出来，用来断言面板真的渲染了数据。 */
function flattenText(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const item of node) flattenText(item, out)
    return out
  }
  if (typeof node === 'object' && node.props) flattenText(node.props.children, out)
  return out
}

/** 收集元素树里的 className，用来断言某个控件到底有没有渲染。 */
function collectClasses(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectClasses(item, out)
    return out
  }
  if (node.props) {
    if (typeof node.props.className === 'string') out.push(node.props.className)
    collectClasses(node.props.children, out)
  }
  return out
}

/** 收集元素树里的标签名，用来断言某个控件到底有没有渲染。 */
function collectTags(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectTags(item, out)
    return out
  }
  if (node.type) {
    if (typeof node.type === 'string') out.push(node.type)
    collectTags(node.props?.children, out)
  }
  return out
}

/** 在元素树里按条件找第一个节点。 */
function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findNode(item, predicate)
      if (hit) return hit
    }
    return null
  }
  if (node.props) {
    if (predicate(node)) return node
    return findNode(node.props.children, predicate)
  }
  return null
}

function loadClientModule(reactShim) {
  let definition = null
  const fakeWindow = {
    __ModuleLoader__: {
      load(def) {
        definition = def
      },
    },
  }
  const requireShim = (specifier) => {
    if (specifier === 'react') return reactShim.api
    throw new Error(`unexpected require: ${specifier}`)
  }
  // eslint-disable-next-line no-new-func
  const run = new Function('window', 'console', clientSource)
  run(fakeWindow, { warn() {}, log() {}, error() {} })
  assert.ok(definition, '客户端模块应调用 window.__ModuleLoader__.load')
  assert.equal(definition.id, '@yjwffgsfm/dsh-model-benchmark')
  return definition.factory(requireShim)
}

const dictionary = {}
for (const key of [
  'tabTitle', 'tabGuide', 'title', 'noProviders', 'noModelMatch', 'chooseFirst', 'start', 'stop',
  'ttft', 'tps', 'hitRate', 'historyEmpty', 'colIndex', 'colMode', 'colTtft', 'colOut', 'colTps',
  'colTpot', 'colPrompt', 'colCache', 'colTotal', 'summaryPrefix', 'failedRows', 'statusStep',
  'statusPlan', 'liveStream', 'search', 'providers', 'models', 'params', 'mode', 'modeSpeed',
  'modeCache', 'runs', 'warmup', 'maxTokens', 'context', 'temperature', 'exportJson', 'exportCsv',
  'clear', 'refresh', 'refresh', 'refreshing', 'message', 'error', 'footer', 'cancelHint',
  'showIdle', 'hideIdle', 'unregistered', 'groupError', 'loadFailed', 'noLlm', 'statusIdle',
  'statusDone', 'statusAborted', 'statusFailed', 'running', 'temperatureAuto', 'clickTab',
  'usageMissing', 'estimated', 'sec', 'tpsUnit', 'tokens', 'usageMissing', 'modelUnregistered',
]) {
  dictionary[key] = key
}

function makeT() {
  return (key, params) => {
    const raw = dictionary[key] ?? key
    if (!params) return raw
    return raw.replace(/\{(\w+)\}/g, (_match, name) => (name in params ? String(params[name]) : `{${name}}`))
  }
}

/** 右栏标签注册表替身：只记下注册过的定义。 */
function makeTabRegistry(tabs) {
  return {
    register(definition) {
      tabs.push(definition)
      return () => {}
    },
  }
}

/**
 * 客户端 ctx 替身。
 *
 * `inject` 按真实语义建模：依赖齐了才执行回调，服务晚到时补执行一次。
 */
function makeClientCtx(services = {}) {
  const state = { ...services }
  const tabs = []
  const slots = []
  const seats = []
  const disposers = []

  const track = (dispose) => {
    if (typeof dispose === 'function') disposers.push(dispose)
    return typeof dispose === 'function' ? dispose : () => {}
  }

  const injected = () => ({
    get(name) {
      return state[name]
    },
    effect(fn) {
      return track(fn())
    },
    slots: ctx.slots,
  })

  const ctx = {
    effect(fn) {
      return track(fn())
    },
    get(name) {
      return state[name]
    },
    inject(deps, callback) {
      const seat = { deps, callback, ran: false }
      seats.push(seat)
      if (deps.every((dep) => state[dep] !== undefined)) {
        seat.ran = true
        callback(injected())
      }
      return { dispose() {} }
    },
    slots: {
      inject(name, callback) {
        return track(callback())
      },
      register(description, component) {
        slots.push({ description, component })
        return () => {}
      },
    },
    locale: {
      register() {
        return () => {}
      },
      bind() {
        return makeT()
      },
    },
  }

  return {
    ctx,
    tabs,
    slots,
    seats,
    disposers,
    /** 模拟宿主晚一步 provide 某个服务：把等它的座位补跑一次。 */
    provide(name, service) {
      state[name] = service
      for (const seat of seats) {
        if (seat.ran) continue
        if (!seat.deps.every((dep) => state[dep] !== undefined)) continue
        seat.ran = true
        seat.callback(injected())
      }
    },
  }
}

function panelFromHarness(harness) {
  const entry = harness.slots.find((row) => row.description.name === 'sidebar.right.pane.tab')
  assert.ok(entry && typeof entry.component === 'function', '应注册右栏面板组件')
  return entry.component
}

function loadPanel(shim) {
  const client = loadClientModule(shim)
  const harness = makeClientCtx()
  client.apply(harness.ctx)
  return { Panel: panelFromHarness(harness), harness }
}

await testAsync('客户端模块导出 apply / inject，并注册右栏标签与两个插槽', async () => {
  const shim = makeReactShim()
  const client = loadClientModule(shim)
  assert.equal(typeof client.apply, 'function')
  assert.ok(Array.isArray(client.inject) && client.inject.includes('slots'))

  const harness = makeClientCtx()
  harness.provide('sidebarRightTabs', makeTabRegistry(harness.tabs))
  harness.provide('sidebarRight', { openTab() {} })
  const { ctx, tabs, slots } = harness

  client.apply(ctx)
  assert.equal(tabs.length, 1, '应注册一个右栏标签')
  assert.equal(tabs[0].id, 'dsh-model-benchmark')
  assert.equal(tabs[0].kind, 'model-benchmark')
  assert.ok(Array.isArray(tabs[0].guide) && tabs[0].guide.length === 1, '应有一张 guide 卡片')
  assert.equal(typeof tabs[0].guide[0].icon, 'function')

  const names = slots.map((entry) => entry.description.name)
  assert.deepEqual(names, ['sidebar.right.pane.tab', 'conversation.input.right'])
  assert.equal(slots[0].description.key, 'dsh-model-benchmark')
  assert.equal(slots[1].description.id, 'model-benchmark-open')
  assert.ok(slots[1].description.order >= 500, '入口要排在输入框那一组的末尾，紧挨模型选择器')
})

await testAsync('右栏服务晚一步提供时，标签照样注册（首帧不再空白）', async () => {
  const client = loadClientModule(makeReactShim())
  const { ctx, tabs, provide } = makeClientCtx()

  client.apply(ctx)
  assert.equal(tabs.length, 0, '服务还没提供时，标签不可能注册')

  provide('sidebarRightTabs', makeTabRegistry(tabs))
  assert.equal(tabs.length, 1, '服务一就绪就要把标签补注册上')
  assert.equal(tabs[0].kind, 'model-benchmark')
  assert.equal(tabs[0].id, 'dsh-model-benchmark', '正文插槽按 id 取，id 必须和 key 一致')
})

await testAsync('服务就绪前点了入口按钮，就绪后自动补开标签', async () => {
  const client = loadClientModule(makeReactShim())
  const { ctx, tabs, slots, provide } = makeClientCtx()

  client.apply(ctx)
  const entry = slots.find((row) => row.description.name === 'conversation.input.right')
  assert.ok(entry, '输入框入口应该已注册')
  await entry.description.inject().open()

  const opened = []
  provide('sidebarRightTabs', makeTabRegistry(tabs))
  provide('sidebarRight', {
    openTab(kind) {
      opened.push(kind)
    },
  })
  assert.deepEqual(opened, ['model-benchmark'], '哪怕服务晚到，那次点击也要补上')
})

/** 右栏控制器替身：收起次数与展开状态。 */
function makeRightController(expanded = false) {
  const calls = { toggleExpanded: 0, openTab: [] }
  const state = { expanded }
  return {
    calls,
    isExpanded: () => state.expanded,
    toggleExpanded() {
      calls.toggleExpanded += 1
      state.expanded = !state.expanded
    },
    openTab(kind) {
      calls.openTab.push(kind)
      state.expanded = true
    },
  }
}

/** 停掉用例留下的观察定时器，免得拖着进程不退出。 */
function disposeAll(harness) {
  for (const dispose of harness.disposers.splice(0)) {
    try {
      dispose()
    } catch {
      // 清理失败与用例结论无关
    }
  }
}

await testAsync('启动时右栏恢复成展开：自动收起一次', async () => {
  const client = loadClientModule(makeReactShim())
  const harness = makeClientCtx()
  client.apply(harness.ctx)

  const controller = makeRightController(true)
  harness.provide('sidebarRight', controller)

  assert.equal(controller.calls.toggleExpanded, 1, '宿主恢复出来的展开状态要收回去')
  assert.equal(controller.isExpanded(), false, '收起之后应处于折叠状态')
  disposeAll(harness)
})

await testAsync('启动时右栏本来就收起：不碰它', async () => {
  const client = loadClientModule(makeReactShim())
  const harness = makeClientCtx()
  client.apply(harness.ctx)

  const controller = makeRightController(false)
  harness.provide('sidebarRight', controller)
  await new Promise((resolve) => setTimeout(resolve, 250))

  assert.equal(controller.calls.toggleExpanded, 0, '没展开就不该有收起动作')
  disposeAll(harness)
})

await testAsync('用户亲手打开右栏后，启动收起不再跟它抢', async () => {
  const client = loadClientModule(makeReactShim())
  const harness = makeClientCtx()
  client.apply(harness.ctx)

  const entry = harness.slots.find((row) => row.description.name === 'conversation.input.right')
  assert.ok(entry, '输入框入口应该已注册')
  await entry.description.inject().open()

  const controller = makeRightController(false)
  harness.provide('sidebarRight', controller)
  assert.deepEqual(controller.calls.openTab, ['model-benchmark'], '晚到的那次点击仍要补开')

  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(controller.calls.toggleExpanded, 0, '用户开过的面板不能被启动收起关掉')
  disposeAll(harness)
})

await testAsync('面板在空数据下能渲染出空态而不是抛错', async () => {
  const shim = makeReactShim()
  const { Panel, harness } = loadPanel(shim)
  shim.reset()
  const tree = Panel({ t: makeT() })
  const text = flattenText(tree).join(' ')
  assert.match(text, /noProviders|…/, `空态文案缺失：${text.slice(0, 200)}`)
  disposeAll(harness)
})

await testAsync('面板在有数据/有结果时渲染出模型名与指标', async () => {
  const bag = []
  bag[0] = {
    loading: false,
    error: '',
    data: {
      llm: true,
      warnings: [],
      providers: [
        {
          id: 'alpha',
          name: 'Alpha',
          registered: true,
          error: '',
          models: [
            { id: 'alpha-small', name: 'Small', description: '', inputModalities: ['text'], badge: null },
            { id: 'alpha-big', name: 'Big', description: '', inputModalities: ['text'], badge: null },
          ],
        },
        { id: 'ghost', name: 'Ghost', registered: false, error: '未注册适配器', models: [] },
      ],
    },
  }
  bag[1] = 'alpha'
  bag[2] = 'alpha-small'
  bag[11] = false
  bag[12] = { text: 'statusDone', kind: 'ok' }
  bag[13] = { chars: 0, ttftMs: null }
  bag[14] = [
    {
      ok: true,
      mode: '测速',
      ttftMs: 200,
      outTokens: 10,
      tps: 50,
      tpotMs: 20,
      promptTokens: 30,
      hitRate: 40,
      totalMs: 400,
      provider: 'alpha',
      model: 'alpha-small',
      at: 1,
    },
  ]
  bag[15] = []
  bag[16] = { ttftMs: 200, tps: 50, hitRate: 40, failed: 0, note: '原样重放命中 40%' }

  const shim = makeReactShim(bag)
  const { Panel, harness } = loadPanel(shim)
  shim.reset()
  const tree = Panel({ t: makeT() })
  const text = flattenText(tree).join(' ')
  assert.match(text, /Alpha/, '接口名应出现')
  assert.match(text, /Small/, '模型名应出现')
  assert.match(text, /alpha-small/, '模型 id 应出现')
  assert.match(text, /0\.2/, 'TTFT 应按秒展示（200ms → 0.2s）')
  assert.match(text, /40\.0/, '命中率应出现')
  assert.match(text, /原样重放命中 40%/, '汇总注脚应出现')
  assert.match(text, /\bstart\b/, '开始按钮必须渲染出可见文字')
  assert.ok(collectClasses(tree).includes('mbm-btn'), '动作行应渲染按钮')
  assert.doesNotMatch(text, /Big/, '模型选择器默认折叠，别的模型不该占着位置')
  assert.match(text, /Small/, '折叠时应显示当前选中的模型名')
  disposeAll(harness)
})

await testAsync('点开模型选择器后才渲染搜索框与完整列表', async () => {
  const bag = []
  bag[0] = {
    loading: false,
    error: '',
    data: {
      llm: true,
      warnings: [],
      providers: [
        {
          id: 'alpha',
          name: 'Alpha',
          registered: true,
          error: '',
          models: [
            { id: 'alpha-small', name: 'Small', description: '', inputModalities: ['text'], badge: null },
            { id: 'alpha-big', name: 'Big', description: '', inputModalities: ['text'], badge: null },
          ],
        },
      ],
    },
  }
  bag[1] = 'alpha'
  bag[2] = 'alpha-small'
  bag[4] = true // pickerOpen

  const shim = makeReactShim(bag)
  const { Panel, harness } = loadPanel(shim)
  shim.reset()
  const tree = Panel({ t: makeT() })
  const text = flattenText(tree).join(' ')
  assert.match(text, /Big/, '展开后应列出全部模型')
  const classes = collectClasses(tree)
  assert.ok(classes.includes('mbm-models'), '展开后应出现模型列表')
  assert.ok(collectTags(tree).includes('input'), '展开后那一行本身应变成输入框')
  assert.ok(!classes.includes('mbm-input'), '展开时不应额外渲染搜索框')
  disposeAll(harness)
})

await testAsync('上下文填 4k 时，请求体里的 contextTokens 是 4000', async () => {
  const bag = []
  bag[0] = {
    loading: false,
    error: '',
    data: {
      llm: true,
      warnings: [],
      providers: [
        {
          id: 'alpha',
          name: 'Alpha',
          registered: true,
          error: '',
          models: [{ id: 'alpha-small', name: 'Small', description: '', inputModalities: ['text'], badge: null }],
        },
      ],
    },
  }
  bag[1] = 'alpha'
  bag[2] = 'alpha-small'
  bag[9] = '4k' // contextText
  bag[10] = '' // temperature

  const shim = makeReactShim(bag)
  const { Panel, harness } = loadPanel(shim)
  shim.reset()
  const tree = Panel({ t: makeT() })

  const startButton = findNode(
    tree,
    (node) => node.type === 'button' && node.props['data-variant'] === 'primary',
  )
  assert.ok(startButton, '应找到「开始」按钮')
  assert.equal(startButton.props.disabled, false, '选好接口与模型后开始按钮应可点')

  const captured = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null })
    return { ok: true, status: 200, body: null, text: async () => '' }
  }
  try {
    await startButton.props.onClick()
  } catch {
    /* streamRun 拿不到流会抛，这里只关心发出去的请求体 */
  } finally {
    globalThis.fetch = realFetch
  }

  assert.equal(captured.length, 1, '应发出一次 /run 请求')
  assert.match(captured[0].url, /\/api\/dsh-model-benchmark\/run$/)
  assert.equal(captured[0].body.contextTokens, 4000)
  assert.equal(captured[0].body.provider, 'alpha')
  assert.equal(captured[0].body.model, 'alpha-small')
  disposeAll(harness)
})

await testAsync('面板参数的初始值来自宿主 /health 的 defaults', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        ok: true,
        llm: true,
        defaults: { mode: 'cache', runs: 7, warmup: 2, maxTokens: 256, contextTokens: 4000 },
      }),
  })
  try {
    const client = loadClientModule(makeReactShim())
    const harness = makeClientCtx()
    client.apply(harness.ctx)
    await new Promise((resolve) => setTimeout(resolve, 20))

    const tree = panelFromHarness(harness)({ t: makeT() })
    assert.ok(
      findNode(tree, (node) => node.type === 'input' && node.props?.value === 7),
      '测量次数应取宿主基线的 7',
    )
    assert.ok(
      findNode(tree, (node) => node.type === 'input' && node.props?.value === 256),
      '输出上限应取宿主基线的 256',
    )
    assert.ok(
      findNode(tree, (node) => node.type === 'input' && node.props?.value === '4000'),
      '上下文应取宿主基线的 4000',
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

console.log('\nsource guards:')

/** 宿主半侧与浏览器半侧的源码：注释洁净度与默认值一致性都在原文上查。 */
const libSources = {
  'lib/client.js': clientSource,
  'lib/core.js': await fsp.readFile(new URL('../lib/core.js', import.meta.url), 'utf8'),
  'lib/index.js': await fsp.readFile(new URL('../lib/index.js', import.meta.url), 'utf8'),
}

/** 源码注释只描述当前状态与约束，不记录过程。 */
const NARRATIVE_WORDS = [
  '以前', '之前', '原先', '曾经', '第一次', '第二次', '后来',
  '改成', '临时', '旧版', '注释掉', '待删', 'HACK', 'FIXME', 'XXX',
]

test('面板参数初始值与 core.DEFAULTS 逐项一致', () => {
  const start = clientSource.indexOf('const PANEL_DEFAULTS = {')
  assert.ok(start > 0, '应能找到 PANEL_DEFAULTS')
  const block = clientSource.slice(start, clientSource.indexOf('}', start))
  const pairs = [...block.matchAll(/^\s+([A-Za-z][A-Za-z0-9]*):\s*(?:'([^']*)'|(\d+)),?\s*$/gm)]
  assert.ok(pairs.length >= 5, `应解析出面板初始值，实际 ${pairs.length} 项`)
  for (const [, key, text, num] of pairs) {
    const value = text === undefined ? Number(num) : text
    assert.equal(value, core.DEFAULTS[key], `面板初始值 ${key} 与 core.DEFAULTS 漂移`)
  }
})

test('注释：无叙述性残留、无被注释的代码', () => {
  const commentedCode = /^\s*(?:\/\/|\*)\s*(?:const|let|var|function|return|await|import|export|if|for|while)\b/
  const offenders = []
  for (const [file, source] of Object.entries(libSources)) {
    source.split('\n').forEach((line, index) => {
      if (!/^\s*(?:\/\/|\*|\/\*)/.test(line)) return
      const word = NARRATIVE_WORDS.find((candidate) => line.includes(candidate))
      if (word !== undefined) offenders.push(`${file}:${index + 1} 叙述词「${word}」`)
      if (commentedCode.test(line)) offenders.push(`${file}:${index + 1} 被注释的代码`)
    })
  }
  assert.deepEqual(offenders, [], '注释只写当前状态与约束，过程归 commit message 与 ADR')
})

/** 抽字典里的顶层键。 */
function dictKeys(block) {
  return [...block.matchAll(/^\s{6}([A-Za-z][A-Za-z0-9]*):/gm)].map((match) => match[1])
}

test('文案字典：中英键集一致，且无多余、无缺失', () => {
  const zhStart = clientSource.indexOf('const zh = {')
  const enStart = clientSource.indexOf('const en = {')
  const cssStart = clientSource.indexOf('const CSS = `')
  assert.ok(zhStart > 0 && enStart > zhStart && cssStart > enStart, '字典与样式块应能被定位')
  const zh = dictKeys(clientSource.slice(zhStart, enStart))
  const en = dictKeys(clientSource.slice(enStart, cssStart))
  assert.ok(zh.length > 50, `中文字典应有内容，实际 ${zh.length} 条`)
  assert.deepEqual(zh.slice().sort(), en.slice().sort(), '中英文键集必须一致')

  const used = new Set([...clientSource.matchAll(/\bt\('([A-Za-z0-9]+)'/g)].map((match) => match[1]))
  assert.deepEqual(zh.filter((key) => !used.has(key)), [], '字典里不应有没人用的键')
  assert.deepEqual([...used].filter((key) => !zh.includes(key)), [], '用到的键必须在字典里')
})

test('样式：用到的类都有定义，定义的类都被用到', () => {
  const cssStart = clientSource.indexOf('const CSS = `')
  const cssEnd = clientSource.indexOf('\n`\n', cssStart)
  assert.ok(cssStart > 0 && cssEnd > cssStart, '样式块应能被定位')
  const css = clientSource.slice(cssStart, cssEnd)
  const defined = new Set([...css.matchAll(/\.(mbm-[a-zA-Z0-9-]+)/g)].map((match) => match[1]))

  const jsx = clientSource.slice(clientSource.indexOf('function BenchPanel'))
  const used = new Set()
  for (const match of jsx.matchAll(/className: ?'([^']+)'|'((?:mbm-)[a-zA-Z0-9-]+[^']*)'/g)) {
    const value = match[1] ?? match[2] ?? ''
    for (const token of value.split(/\s+/)) if (token.startsWith('mbm-')) used.add(token)
  }
  assert.ok(used.size > 20, `应识别出面板用到的类，实际 ${used.size}`)
  assert.deepEqual([...used].filter((name) => !defined.has(name)), [], '用到的类必须有样式')
  assert.deepEqual([...defined].filter((name) => !used.has(name)), [], '没人用的类应删除')
})

/* ------------------------------------------------------------ 收尾 */
await fsp.rm(tmpHome, { recursive: true, force: true })

console.log('')
if (failures.length > 0) {
  console.error(`✗ ${failures.length} 条失败，${passed} 条通过\n`)
  for (const failure of failures) console.error(`- ${failure.name}: ${failure.error?.stack ?? failure.error}`)
  process.exit(1)
}
console.log(`✓ 全部通过（${passed} 条）`)
