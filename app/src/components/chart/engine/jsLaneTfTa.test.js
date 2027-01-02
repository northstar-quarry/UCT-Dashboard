// ⭐⭐ (2026-12-13) A HELPER COMPUTED ON A HIGHER TIMEFRAME: `bar.tfTa(code, name, src, len)`, Pine's
// request.security(syminfo.tickerid, 'D', ta.atr(14)).
//
// ⚰️ multi_timeframe-005 failed again on master 57f1e3b0 (dev sets A and canary2): asked for "the daily ATR on a 5 minute
// chart", the writer built Wilder's ATR from one daily read per session of the chart, so on a chart of a few sessions the
// ATR never seeded and the pane showed n/a. `bar.tf(code, src, k)` could read the days, but a writer has to rebuild the
// helper by hand from 15 reads. Now one call computes it on the higher timeframe's own closed periods:
//   * equal, bar for bar, to the formula lane's tf(<name>(src, len), code) (the one authority);
//   * there from the chart's FIRST bar on a chart of three sessions;
//   * the table is one, in the bounds file, the sandbox and the Python twin; a name, source or length outside it is
//     refused by name.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { readTree, parseReadKey, readHelperOf, SCRIPT_READ_HELPERS } from './jsLane/scriptReads.js'
import { PRELUDE } from './jsLane/prelude.js'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import CROSS from '../builder/authoring/crossContext.json'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const script = (source, outputs) => ({ id: 'u_tfta', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_tfta', rev: 1, source, timeframes: ['D'] }, outputs: outputs.map((key) => ({ key, type: 'line' })) })
const formula = (tree, id) => ({ schemaVersion: 1, id, version: 1, compute: { kind: 'ast', fn: `f:${id}`, rev: 1, ast: tree },
  meta: { name: id }, placement: { target: 'pane', pane: { height: 0.15 } }, inputs: [], plots: [{ key: 'v', label: id, style: 'line', role: 'primary' }] })

// FORTY finished days, then the chart: THREE sessions of 5 minute bars
const FRAME_DAYS = []
for (let d = Date.UTC(2025, 9, 1); FRAME_DAYS.length < 43; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6) FRAME_DAYS.push(new Date(d).toISOString().slice(0, 10))
}
const DAILY = FRAME_DAYS.map((t, j) => ({ t, o: 100 + j, h: 103 + j + (j % 3), l: 98 + j - (j % 2), c: 101 + j - (j % 4), v: 5000 + 37 * j }))
const FIVE = []
for (const d of FRAME_DAYS.slice(-3)) {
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

describe('bar.tfTa(code, name, src, len): the formula lane\'s tf(<name>(src, len), code)', () => {
  it('the table is one: the bounds file\'s, in the sandbox too; a key outside it is no read', () => {
    expect(SCRIPT_READ_HELPERS).toEqual(CROSS.scriptReadHelpers)
    const literal = /var __READ_HELPERS = (\{[^}]*\});/.exec(PRELUDE)
    expect(literal).not.toBe(null)
    const kinds = Object.fromEntries(Object.entries(CROSS.scriptReadHelpers).map(([k, s]) => [k, s.series === 'src' ? 'src' : 'len']))
    expect(JSON.parse(literal[1].replace(/(\w+):/g, '"$1":'))).toEqual(kinds)
    expect(PRELUDE).toContain(`var __READ_HELPER_LEN_MAX = ${CROSS.scriptReadHelperLenMax};`)
    expect(parseReadKey('|D|atr(14)')).toEqual({ base: '|D|close', sym: '', tf: 'D', field: 'atr(14)', back: 0 })
    expect(readTree('', 'D', 'ema(close,10)')).toEqual({ type: 'tf', value: 'D', args: [
      { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 10 }] }] })
    expect(readTree('', 'D', 'atr(14)').args[0]).toEqual({ type: 'call', name: 'atrPine', args: [{ type: 'series', name: 'high' },
      { type: 'series', name: 'low' }, { type: 'series', name: 'close' }, { type: 'num', value: 14 }] })
    // CONTROL: not a helper, a source where none is taken, none where one is, a length past the bound, the chart's own tf
    for (const f of ['macd(close,12)', 'atr(close,14)', 'ema(14)', `sma(close,${CROSS.scriptReadHelperLenMax + 1})`, 'ema(foo,5)']) {
      expect(readHelperOf(f), f).toBe(null)
    }
    expect(parseReadKey('||atr(14)').base).toBe('||atr(14)')                // no timeframe: no helper, an undeclared read
  })

  it('⭐⭐ the daily ATR, EMA and RSI on a 5 minute chart of three sessions equal the formula lane, from the first bar', () => {
    const src = `indicator({ timeframes: ['D'], outputs: { atr: {}, ema: {}, rsi: {} }, compute(bar) {
      return { atr: bar.tfTa('D', 'atr', 14), ema: bar.tfTa('D', 'ema', 'close', 10), rsi: bar.tfTa('D', 'rsi', 'hl2', 14) } } })`
    const d = script(src, ['atr', 'ema', 'rsi'])
    const cols = computeFor(d, FIVE, {}, ctxOf(d))
    expect(columnErrors(cols)).toEqual({})
    for (const [key, field] of [['atr', 'atr(14)'], ['ema', 'ema(close,10)'], ['rsi', 'rsi(hl2,14)']]) {
      const f = formula(readTree('', 'D', field), `u_tfta_${key}`)
      const ref = vals(computeFor(f, FIVE, {}, ctxOf(f)).v)
      expect(vals(cols[key]), key).toEqual(ref)
      expect(ref.every((v) => v !== null), key).toBe(true)             // not vacuous: the first bar holds it
    }
    // and it is the LAST FINISHED day's: one value per session, changing only when a day finishes
    const atr = vals(cols.atr)
    expect(new Set(atr).size).toBe(3)
  })

  it('⭐⭐ k closed periods back: the value of the day before, from the first bar of a chart of three sessions', () => {
    const src = `indicator({ timeframes: ['D'], outputs: { now: {}, was: {}, atr: {} }, compute(bar) {
      return { now: bar.tfTa('D', 'ema', 'close', 10), was: bar.tfTa('D', 'ema', 'close', 10, 1), atr: bar.tfTa('D', 'atr', 14, 2) } } })`
    const d = script(src, ['now', 'was', 'atr'])
    const cols = computeFor(d, FIVE, {}, ctxOf(d))
    expect(columnErrors(cols)).toEqual({})
    for (const [key, field, k] of [['now', 'ema(close,10)', 0], ['was', 'ema(close,10)', 1], ['atr', 'atr(14)', 2]]) {
      const f = formula(readTree('', 'D', field, k), `u_tfta_${key}`)
      expect(vals(cols[key]), key).toEqual(vals(computeFor(f, FIVE, {}, ctxOf(f)).v))
    }
    const now = vals(cols.now); const was = vals(cols.was)
    expect(was.every((v) => v !== null)).toBe(true)
    // the day before's own value: what the read at 0 showed one session earlier, and another number than today's
    expect(was[120]).toBe(now[0])
    expect(was[240]).toBe(now[120])
    expect(was[0]).not.toBe(now[0])
    expect(parseReadKey('|W|ema(close,20)|1')).toEqual({ base: '|W|close', sym: '', tf: 'W', field: 'ema(close,20)', back: 1 })
    expect(readTree('', 'D', 'ema(close,10)', 1).args[0]).toEqual({ type: 'offset', value: 1, args: [readTree('', 'D', 'ema(close,10)').args[0]] })
  })

  it('⛔ a name, source or length it cannot compute is refused by name', () => {
    const run = (call) => {
      const d = script(`indicator({ timeframes: ['D'], outputs: { v: {} }, compute(bar) { return { v: ${call} } } })`, ['v'])
      return Object.values(columnErrors(computeFor(d, FIVE, {}, ctxOf(d)))).map((e) => e.message).join(' ')
    }
    expect(run("bar.tfTa('D', 'macd', 'close', 12)")).toMatch(/bar\.tfTa computes sma, ema/)
    expect(run("bar.tfTa('D', 'ema', 'typical', 12)")).toMatch(/the source is one of/)
    expect(run("bar.tfTa('D', 'atr', 0)")).toMatch(/the length is a whole number from 1 to 500/)
    expect(run("bar.tfTa('W', 'atr', 14)")).toMatch(/not declared in the indicator's timeframes list/)
    expect(run("bar.tfTa('D', 'atr', 14, 1.5)")).toMatch(/the count back after the length is a whole number from 0/)
  })
})
