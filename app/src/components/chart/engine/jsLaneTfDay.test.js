// ⭐⭐ (2026-12-21, set n capability-N134) THE DATE OF A FINISHED DAY: `bar.tf('D', 'day', k)` / `bar.tf('D', 'time', k)`.
//
// ⚰️ "List every distribution day of the last 25 sessions: its date, its percent change ...": the script read each finished
// day's close and volume with `bar.tf('D', src, k)` and had no date for them, so it collected days from the chart's own
// sessions in `bar.state`. The member's 5 minute chart opens with 960 bars (five sessions), and 8 of 9 dates in the table
// read n/a (98% of that idea's grades failed). The date is now read like the values: the day whose values
// `bar.tf('D', src, k)` gives, off the daily bars the host holds, however few sessions the chart has loaded.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { installScriptSandbox, resetScriptColumns, warmScriptLane } from './scriptColumns'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { runtimeObjectsOf } from './runtime/runtimeObjects.js'
import { createJsWorkerClient } from './jsLane/jsWorkerClient.js'
import { answerJob } from './jsLane/jsWorkerCore.js'
import { packBars } from './jsLane/packBars.js'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const script = (source, outputs, timeframes = ['D']) => ({ id: 'u_tfday', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_tfday', rev: 1, source, timeframes }, outputs: outputs.map((key) => ({ key, type: 'line' })) })

// TWENTY-THREE finished days (a holiday left out), then the chart: THREE sessions of 5 minute bars, extended hours
const FRAME_DAYS = []
for (let d = Date.UTC(2025, 11, 1); FRAME_DAYS.length < 23; d += 86400000) {
  const wd = new Date(d).getUTCDay(), iso = new Date(d).toISOString().slice(0, 10)
  if (wd !== 0 && wd !== 6 && iso !== '2025-12-25') FRAME_DAYS.push(iso)
}
const DAILY = FRAME_DAYS.map((t, j) => ({ t, o: 100 + j, h: 103 + j, l: 98 + j, c: 101 + j * 1.25, v: 5000 + j }))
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
const tableTexts = (cols) => {
  const o = runtimeObjectsOf(cols)
  const tb = o && o.live.find((x) => x.family === 'table')
  return tb ? tb.cells.filter((c) => c.col === 0).sort((a, b) => a.row - b.row).map((c) => c.props.text) : null
}
// the chart day each 5 minute bar is in, as an index of FRAME_DAYS
const frameIndexOf = (i) => FRAME_DAYS.indexOf(CHART_DAYS[Math.floor(i / 120)])

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe("bar.tf('D', 'day' | 'time', k): the date of the day the daily read gives", () => {
  it('⭐⭐ THE FINDING: a table of 22 finished days has every date on a chart of three sessions', () => {
    const src = `indicator({ timeframes: ['D'], outputs: { r: {} }, compute(bar) {
      if (!bar.isLast) return { r: null }
      const rows = []
      for (let k = 0; k < 23; k++) rows.push([bar.tf('D', 'day', k) ?? 'none'])
      bar.table('t', null, rows)
      return { r: 1 } } })`
    const d = script(src, ['r'])
    const cols = computeFor(d, FIVE, {}, ctxOf(d))
    expect(columnErrors(cols)).toEqual({})
    const want = FRAME_DAYS.slice(0, 22).reverse()           // the last bar is inside day 22, so day 21 is k = 0
    expect(tableTexts(cols)).toEqual([...want, 'none'])      // a day the daily bars do not hold has no date
    expect(want).not.toContain('2025-12-25')                 // the days are the daily bars', never weekdays counted back
  })

  it('⭐ on every bar, the date is the day whose close bar.tf reads (k = 0 and 2), never a later one', () => {
    const src = `indicator({ timeframes: ['D'], outputs: { t0: {}, t2: {}, c2: {} }, compute(bar) {
      return { t0: bar.tf('D', 'time'), t2: bar.tf('D', 'time', 2), c2: bar.tf('D', 'close', 2) } } })`
    const d = script(src, ['t0', 't2', 'c2'])
    const cols = computeFor(d, FIVE, {}, ctxOf(d))
    expect(columnErrors(cols)).toEqual({})
    const t0 = vals(cols.t0), t2 = vals(cols.t2), c2 = vals(cols.c2)
    for (let i = 0; i < FIVE.length; i++) {
      const fi = frameIndexOf(i)
      expect(t0[i]).toBe(Date.parse(FRAME_DAYS[fi - 1]))     // the last FINISHED day: the one before the bar's own
      expect(t2[i]).toBe(Date.parse(FRAME_DAYS[fi - 3]))
      expect(DAILY.find((r) => Date.parse(r.t) === t2[i]).c).toBe(c2[i])
      expect(t0[i]).toBeLessThan(Date.parse(CHART_DAYS[Math.floor(i / 120)]))
    }
  })

  it('⛔ CONTROL: days collected from the chart\'s own sessions in bar.state reach only the sessions it holds', () => {
    const src = `indicator({ timeframes: ['D'], outputs: { r: {} }, compute(bar) {
      const st = bar.state; st.days ??= []
      if (st.days[st.days.length - 1] !== bar.session.day) st.days.push(bar.session.day)
      if (!bar.isLast) return { r: null }
      const rows = []
      for (let k = 0; k < 5; k++) rows.push([st.days[st.days.length - 2 - k] ?? 'n/a'])
      bar.table('t', null, rows)
      return { r: 1 } } })`
    const d = script(src, ['r'])
    expect(tableTexts(computeFor(d, FIVE, {}, ctxOf(d)))).toEqual([FRAME_DAYS[21], FRAME_DAYS[20], 'n/a', 'n/a', 'n/a'])
  })

  it('on a daily chart it is the chart\'s own bar k back', () => {
    const src = `indicator({ timeframes: ['D'], outputs: { t0: {}, t3: {} }, compute(bar) {
      return { t0: bar.tf('D', 'time'), t3: bar.tf('D', 'time', 3) } } })`
    const d = script(src, ['t0', 't3'])
    const cols = computeFor(d, DAILY, {}, { tf: 'D', sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null })
    expect(columnErrors(cols)).toEqual({})
    const ms = DAILY.map((r) => Date.parse(r.t))
    expect(vals(cols.t0)).toEqual(ms)
    expect(vals(cols.t3)).toEqual(ms.map((_, i) => (i >= 3 ? ms[i - 3] : null)))
  })

  it('⛔ a date is read on D only, refused by name on another timeframe; a check run (no reads) has none', () => {
    const src = `indicator({ timeframes: ['D', 'W'], outputs: { r: {} }, compute(bar) { return { r: bar.tf('W', 'time') } } })`
    const d = script(src, ['r'], ['D', 'W'])
    const said = columnErrors(computeFor(d, FIVE, {}, ctxOf(d))).r.message
    expect(said).toMatch(/a period's date is read on 'D' only/)
    // (2026-12-22, rig P5599 r2 N145) ...and says the served way to find where a week starts, inside the 200 characters the
    // door's self-check hands the writer (`tests/test_js_bases_gate.py` measures that)
    expect(said).toMatch(/; a new week starts where bar\.session\.weekday is below the bar before's; on 'W' read open/)
    const hourly = script(`indicator({ timeframes: ['D', '60'], outputs: { r: {} }, compute(bar) { return { r: bar.tf('60', 'time') } } })`, ['r'], ['D', '60'])
    const other = columnErrors(computeFor(hourly, FIVE, {}, ctxOf(hourly))).r
    if (other) expect(other.message).not.toMatch(/new week/)          // CONTROL: no week hint on a timeframe that is no week
    return loadSandbox().then((Q) => {
      const r = runScript(Q, `indicator({ timeframes: ['D'], outputs: { r: {} }, compute(bar) { return { r: bar.tf('D', 'time') } } })`, { bars: FIVE })
      expect(vals(r.columns.r).every((v) => v === null)).toBe(true)
    })
  })
})

describe('the background worker', () => {
  it('⭐ the date and the values arrive in the same rounds: two posts', async () => {
    const Q = await loadSandbox()
    const posted = []
    const factory = () => {
      const w = { terminate() {}, postMessage(m) { posted.push(m); queueMicrotask(() => w.onmessage?.({ data: answerJob(Q, structuredClone(m)) })) } }
      return w
    }
    installScriptSandbox({ client: createJsWorkerClient({ factory }), pack: packBars, load: async () => ({ Q, run: runScript, ScriptLaneError }) })
    resetScriptColumns()
    const src = `indicator({ timeframes: ['D'], outputs: { t1: {} }, compute(bar) { return { t1: bar.tf('D', 'time', 1) } } })`
    const d = script(src, ['t1'])
    const c = { ...ctxOf(d), hostPane: 'p' }
    computeFor(d, FIVE, {}, c)
    for (let i = 0; i < 60 && posted.length < 2; i++) await new Promise((r) => setTimeout(r, 5))
    for (let i = 0; i < 40; i++) await Promise.resolve()
    const cols = computeFor(d, FIVE, {}, c)
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.t1).at(-1)).toBe(Date.parse(FRAME_DAYS[20]))
    expect(posted).toHaveLength(2)
    installScriptSandbox({ load: async () => ({ Q, run: runScript, ScriptLaneError }) })
  })
})
