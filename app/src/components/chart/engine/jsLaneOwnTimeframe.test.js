// ⭐⭐ (2026-12-19, the owner's ATR% Multiple Cloud) A READ AT THE CHART'S OWN TIMEFRAME IS THE CHART'S OWN BARS.
//
// ⚰️ Deepvue's script reads its SMA and ATR on daily bars on every chart (`resolve: { daily: { timeframe: '1D' } }`). Our
// lane served only HIGHER timeframes: `bar.tfTa('D', ...)` on a daily chart stopped the run (`interpret:timeframe`, "'D' is
// not above 'D'"), and the door sent such a build back, so one program could not read daily values on every chart. Now a
// read at the chart's own timeframe is computed on the chart's own bars, as Pine's request.security at the chart's
// timeframe is: equal, bar for bar, to the same helper on the chart itself.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, ownTimeframeRead } from './scriptColumns'
import './jsLane/install.js'

const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))
const script = (source, outputs, timeframes = ['D']) => ({ id: 'u_owntf', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_owntf', rev: 1, source, timeframes }, outputs: outputs.map((key) => ({ key, type: 'line' })) })

const DAYS = []
for (let d = Date.UTC(2025, 0, 2); DAYS.length < 120; d += 86400000) {
  const wd = new Date(d).getUTCDay()
  if (wd !== 0 && wd !== 6) DAYS.push(new Date(d).toISOString().slice(0, 10))
}
const BARS = DAYS.map((t, j) => ({ t, o: 100 + j, h: 103 + j + (j % 3), l: 98 + j - (j % 2), c: 101 + j - (j % 4), v: 5000 + 37 * j }))
const ctx = (tf) => ({ tf, sym: 'AAPL', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null })

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('a timeframe read at the chart\'s own timeframe', () => {
  it('THE FINDING: the daily SMA, ATR, close and last close read on a DAILY chart are the chart\'s own', () => {
    const src = `indicator({ timeframes: ['D'], outputs: { s: {}, s0: {}, a: {}, a0: {}, c: {}, c0: {}, p: {}, p0: {} }, compute(bar) {
      return { s: bar.tfTa('D', 'sma', 'close', 10), s0: bar.ta.sma('close', 10), a: bar.tfTa('D', 'atr', 14), a0: bar.ta.atr(14),
        c: bar.tf('D', 'close'), c0: bar.close, p: bar.tf('D', 'close', 1), p0: bar.past('close', 1) } } })`
    const d = script(src, ['s', 's0', 'a', 'a0', 'c', 'c0', 'p', 'p0'])
    const cols = computeFor(d, BARS, {}, ctx('D'))
    expect(columnErrors(cols)).toEqual({})
    for (const k of ['s', 'a', 'c', 'p']) {
      const got = vals(cols[k])
      const want = vals(cols[`${k}0`])
      expect(got.length).toBe(BARS.length)
      got.forEach((v, i) => (want[i] === null ? expect(v, `${k}[${i}]`).toBe(null) : expect(v, `${k}[${i}]`).toBeCloseTo(want[i], 9)))
      expect(got.filter((v) => v !== null).length, k).toBeGreaterThan(90)       // not vacuous
    }
  })

  it('the rule is one: the chart\'s own code, whatever its case; a higher one or none is not own', () => {
    expect([ownTimeframeRead('D', 'D'), ownTimeframeRead('w', 'W'), ownTimeframeRead('60', '60')]).toEqual([true, true, true])
    expect([ownTimeframeRead('W', 'D'), ownTimeframeRead('D', '5'), ownTimeframeRead('', 'D'), ownTimeframeRead('D', undefined)])
      .toEqual([false, false, false, false])
  })

  it('CONTROL: a weekly read on the same daily chart is still the higher timeframe\'s last closed week, not the chart', () => {
    const src = `indicator({ timeframes: ['W'], outputs: { w: {}, c: {} }, compute(bar) { return { w: bar.tf('W', 'close'), c: bar.close } } })`
    const d = script(src, ['w', 'c'], ['W'])
    const cols = computeFor(d, BARS, {}, ctx('D'))
    expect(columnErrors(cols)).toEqual({})
    const w = vals(cols.w)
    expect(new Set(w.filter((v) => v !== null)).size).toBeLessThan(30)        // one value per week
    expect(w).not.toEqual(vals(cols.c))
  })
})
