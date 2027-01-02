// ⭐⭐ (2026-12-13, path 69-99 M3) A HIGHER-TIMEFRAME READ k CLOSED PERIODS BACK: `bar.tf(code, src, k)`.
//
// ⚰️ multi_timeframe-005 ("on a 5 minute chart, the daily ATR and how much of it today has used"): the script read the
// last finished day once per session and built a 14-day ATR from the sessions the CHART held. The member's chart opens
// with 960 five-minute bars (five sessions), so the ATR never seeded and the pane stayed empty (measured on the real
// chart: every daily read was finite on 960 of 960 bars, the outputs on 0). Now a script reads the days themselves:
// `bar.tf('D', 'high', k)` is the formula lane's `tf(high[k], 'D')`, k finished days before the last finished one, so a
// 14-day ATR is there from the chart's first bar.
//   * equal, bar for bar, to the formula lane's `tf(src[k], code)` (the one authority over a higher-timeframe value);
//   * never a later day than k = 0 reads (no look-ahead); k out of range is refused by name;
//   * the background worker asks for every read a run needs in ONE round (a run reading 45 values is 2 posts, not 46).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { installScriptSandbox, resetScriptColumns, warmScriptLane } from './scriptColumns'
import { readTree, readKey, parseReadKey, SCRIPT_READ_BACK_MAX } from './jsLane/scriptReads.js'
import { PRELUDE } from './jsLane/prelude.js'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { createJsWorkerClient } from './jsLane/jsWorkerClient.js'
import { answerJob } from './jsLane/jsWorkerCore.js'
import { packBars } from './jsLane/packBars.js'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import CROSS from '../builder/authoring/crossContext.json'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const script = (source, outputs) => ({ id: 'u_tfback', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_tfback', rev: 1, source, timeframes: ['D'] }, outputs: outputs.map((key) => ({ key, type: 'line' })) })
const formula = (tree, id) => ({ schemaVersion: 1, id, version: 1, compute: { kind: 'ast', fn: `f:${id}`, rev: 1, ast: tree },
  meta: { name: id }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [], plots: [{ key: 'v', label: id, style: 'line', role: 'primary' }] })

// TWENTY finished days, then the chart: THREE sessions of 5 minute bars with extended hours (08:00..17:55 New York, EST)
const FRAME_DAYS = []
for (let d = Date.UTC(2025, 11, 1); FRAME_DAYS.length < 23; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6) FRAME_DAYS.push(new Date(d).toISOString().slice(0, 10))
}
const DAILY = FRAME_DAYS.map((t, j) => ({ t, o: 100 + j, h: 103 + j + (j % 3), l: 98 + j - (j % 2), c: 101 + j, v: 5000 + j }))
const CHART_DAYS = FRAME_DAYS.slice(-3)
const FIVE = []
for (const d of CHART_DAYS) {
  for (let k = 0; k < 120; k += 1) {
    const c = 200 + FIVE.length / 100
    FIVE.push({ t: Date.parse(`${d}T13:00:00Z`) / 1000 + k * 300, o: c, h: c + 0.5, l: c - 0.5, c, v: 1000 })
  }
}
const FRAMES = new Map([[frameKey('D', 'AAPL'), { status: SOURCE_STATUS.AVAILABLE, bars: DAILY, newestBarIsForming: false }]])
const ctxOf = (def) => {
  const daily = dailyReadSupplyFor(def, FRAMES, 'AAPL', '5', {})
  return { tf: '5', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
    extended: true, ...(daily && daily.frame ? { dailyFrame: daily.frame } : {}) }
}

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('bar.tf(code, src, k): the formula lane\'s tf(src[k], code)', () => {
  it('the bound is one number, the bounds file\'s, in the sandbox too', () => {
    expect(SCRIPT_READ_BACK_MAX).toBe(CROSS.scriptReadBackMax)
    expect(PRELUDE).toContain(`var __READ_BACK_MAX = ${CROSS.scriptReadBackMax};`)
    expect(readKey('', 'D', 'close', 3)).toBe('|D|close|3')
    expect(readKey('', 'D', 'close', 0)).toBe('|D|close')
    expect(parseReadKey('|D|close|3')).toEqual({ base: '|D|close', sym: '', tf: 'D', field: 'close', back: 3 })
    expect(parseReadKey(`|D|close|${CROSS.scriptReadBackMax + 1}`)).toBe(null)
    expect(parseReadKey('|D|close|0')).toBe(null)
    expect(readTree('', 'D', 'high', 2)).toEqual({ type: 'tf', value: 'D', args: [{ type: 'offset', value: 2, args: [{ type: 'series', name: 'high' }] }] })
  })

  it('⭐⭐ equals the formula lane bar for bar, k = 0, 1 and 5, and a later k is never a later day', () => {
    const src = `indicator({ timeframes: ['D'], outputs: { c0: {}, c1: {}, c5: {}, m3: {} }, compute(bar) {
      return { c0: bar.tf('D', 'close'), c1: bar.tf('D', 'close', 1), c5: bar.tf('D', 'close', 5), m3: bar.tf('D', 'hl2', 3) } } })`
    const d = script(src, ['c0', 'c1', 'c5', 'm3'])
    const cols = computeFor(d, FIVE, {}, ctxOf(d))
    expect(columnErrors(cols)).toEqual({})
    for (const [key, k, field] of [['c0', 0, 'close'], ['c1', 1, 'close'], ['c5', 5, 'close']]) {
      const f = formula(readTree('', 'D', field, k), `u_tfb${k}`)
      const ref = vals(computeFor(f, FIVE, {}, ctxOf(f)).v)
      expect(vals(cols[key])).toEqual(ref)
      expect(ref.every((v) => v !== null)).toBe(true)                    // not vacuous: every bar holds its day
    }
    // the daily close of row j is 101 + j: the first session (row 20) reads row 19 at k = 0, row 18 at k = 1, row 14 at k = 5
    expect(vals(cols.c0)[0]).toBe(120); expect(vals(cols.c1)[0]).toBe(119); expect(vals(cols.c5)[0]).toBe(115)
    expect(vals(cols.c1).every((v, i) => v < vals(cols.c0)[i])).toBe(true)
    const hl2 = (j) => (DAILY[j].h + DAILY[j].l) / 2
    expect(vals(cols.m3)[0]).toBe(hl2(16))
  })

  it('⭐⭐ multi_timeframe-005: a 14-day ATR read from the days draws on a chart of three sessions', () => {
    const src = `indicator({ timeframes: ['D'], inputs: { len: { type: 'int', default: 14 } }, outputs: { atr: {} }, compute(bar) {
      const L = bar.input.len; let sum = 0
      for (let k = 0; k < L; k++) {
        const h = bar.tf('D', 'high', k), l = bar.tf('D', 'low', k), pc = bar.tf('D', 'close', k + 1)
        if (h === null || l === null || pc === null) return { atr: null }
        sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc))
      }
      return { atr: sum / L } } })`
    const d = script(src, ['atr'])
    const cols = computeFor(d, FIVE, {}, ctxOf(d))
    expect(columnErrors(cols)).toEqual({})
    const atr = vals(cols.atr)
    expect(atr.every((v) => v !== null)).toBe(true)                      // every bar, from the chart's first
    // by hand: the first session reads rows 6..19 (k = 0 is row 19), each true range against the close before it
    let sum = 0
    for (let j = 19; j > 5; j -= 1) {
      const h = DAILY[j].h, l = DAILY[j].l, pc = DAILY[j - 1].c
      sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc))
    }
    expect(atr[0]).toBeCloseTo(sum / 14, 10)
  })

  it('⛔ k that is not a whole number from 0 to the bound is refused by name', () => {
    for (const k of ['-1', '1.5', String(CROSS.scriptReadBackMax + 1), "'2'"]) {
      resetScriptColumns()
      const d = script(`indicator({ timeframes: ['D'], outputs: { r: {} }, compute(bar) { return { r: bar.tf('D', 'close', ${k}) } } })`, ['r'])
      expect(columnErrors(computeFor(d, FIVE, {}, ctxOf(d))).r).toMatchObject({ guard: 'script:tf-back' })
    }
  })
})

describe('the background worker asks for every read a run needs in one round', () => {
  it('⭐ six reads: two posts (the run, then the run with every read), never seven', async () => {
    const Q = await loadSandbox()
    const posted = []
    const factory = () => {
      const w = { terminate() {}, postMessage(m) { posted.push(m); queueMicrotask(() => w.onmessage?.({ data: answerJob(Q, structuredClone(m)) })) } }
      return w
    }
    installScriptSandbox({ client: createJsWorkerClient({ factory }), pack: packBars, load: async () => ({ Q, run: runScript, ScriptLaneError }) })
    resetScriptColumns()
    const src = `indicator({ timeframes: ['D'], outputs: { r: {} }, compute(bar) {
      let s = 0; for (let k = 0; k < 2; k++) s += bar.tf('D', 'high', k) - bar.tf('D', 'low', k) + bar.tf('D', 'close', k) * 0
      return { r: s } } })`
    const d = script(src, ['r'])
    const c = { ...ctxOf(d), hostPane: 'p' }
    computeFor(d, FIVE, {}, c)
    for (let i = 0; i < 60 && posted.length < 2; i++) await new Promise((r) => setTimeout(r, 5))
    for (let i = 0; i < 40; i++) await Promise.resolve()
    const cols = computeFor(d, FIVE, {}, c)
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.r).every((v) => v !== null)).toBe(true)
    expect(posted).toHaveLength(2)
    installScriptSandbox({ load: async () => ({ Q, run: runScript, ScriptLaneError }) })
  })
})

// (2027-01-02) a period k back is a step along the values the read at 0 gives (`scriptColumns.js::periodsBack`), never the formula
// engine run again for each k (200 weeks of highs and lows: 5.2 s, now 2.0 s)
describe('periods back are stepped to, and equal the formula lane\'s', () => {
  const days = []
  for (let d = Date.UTC(2022, 0, 3); days.length < 420; d += 86400000) {
    const wd = new Date(d).getUTCDay(), day = new Date(d).toISOString().slice(0, 10)
    if (wd === 0 || wd === 6 || ['2022-04-15', '2022-07-04', '2022-09-05', '2022-12-26'].includes(day)) continue
    // flat stretches: weeks that close on one price must still be counted one by one
    const c = days.length % 60 < 25 ? 100 : 100 + Math.round(20 * Math.sin(days.length / 7))
    days.push({ t: day, o: c - 1, h: c + 2, l: c - 3, c, v: days.length % 50 < 12 ? 0 : 1000 + days.length })
  }
  const cases = [['D', days, 'W'], ['D', days, 'M'], ['5', FIVE, '60']]
  for (const forming of [false, true]) for (const [tf, bars, code] of cases) {
    it(`${code} on a ${tf} chart, newest bar ${forming ? 'forming' : 'finished'}`, () => {
      const ctx = { tf, sym: 'AAPL', newestBarIsForming: forming, exchangeOf: () => null }
      const keys = [], backs = [1, 2, 3, 7, 11], fields = ['open', 'high', 'low', 'close', 'volume']
      for (const f of fields) for (const k of backs) keys.push([f, k])
      const src = `indicator({ name: 'x', timeframes: ['${code}'], outputs: {${keys.map(([f, k]) => `${f}${k}: { type: 'line' }`)}}, compute(bar) { return {${keys.map(([f, k]) => `${f}${k}: bar.tf('${code}', '${f}', ${k})`)}} } })`
      const def = { ...script(src, keys.map(([f, k]) => f + k)), id: `u_step${code}${forming}` }
      def.compute = { ...def.compute, timeframes: [code] }
      const got = computeFor(def, bars, {}, ctx)
      let seen = 0
      for (const [f, k] of keys) {
        const want = vals(computeFor(formula(readTree('', code, f, k), `w_${code}_${f}_${k}_${forming}`), bars, {}, ctx).v)
        expect(vals(got[f + k]), `${f} ${k}`).toEqual(want)
        seen += want.filter((v) => v !== null).length
      }
      expect(seen).toBeGreaterThan(1000)
    })
  }
})
