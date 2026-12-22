// ⭐ 20,000 BARS: a helper that keeps a running total or a sorted window must not drift from the window worked out again
// (`__tests__/helperReferences.js` LONG), whether it was asked on every bar or first asked late.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { limitsFor } from './jsLane/scriptLimits.js'
import { dailyStamps, programOf, saidOf, mismatches, walk } from './__tests__/helperReferenceKit.js'
import { LONG, columnsOf } from './__tests__/helperReferences.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const N = 20000, BARS = walk(dailyStamps(N, Date.UTC(1950, 0, 2)), 5, { vol: 0.01 })
const said = (cases, opts, bars = BARS) => saidOf(runScript(Q, programOf(cases, opts), { bars }, { ...limitsFor(bars.length), ticks: 1e7 }).alerts)

describe('20,000 bars', () => {
  const S = columnsOf(BARS), SPARSE = 'bar.index % 500 === 0 || bar.isLast'
  it('asked on every bar', () => {
    const kept = LONG.filter((c) => !c.walks), calls = kept.flatMap((c) => Object.values(c.js)).join('; ')
    const got = said(kept, { pre: `${calls};`, when: SPARSE })
    expect(Object.keys(got).length).toBe(41)
    expect(mismatches(got, kept, S)).toEqual([])
  })
  it('asked every 500 bars', () => { expect(mismatches(said(LONG, { pre: '', when: SPARSE }), LONG, S)).toEqual([]) })
})

describe('what the references found', () => {
  const one = (js, bars) => Object.values(said([{ id: 'v', js: { v: js } }], { pre: '' }, bars)).map((x) => x.v.v)
  const flat = (o) => dailyStamps(9).map((ms, i) => ({ t: ms / 1000, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 10, ...(i === 4 ? o : {}) }))
  it('hl2, hlc3 and ohlc4 of a bar missing a price are missing (the price was added as 0)', () => {
    for (const [name, field] of [['hl2', 'h'], ['hl2', 'l'], ['hlc3', 'c'], ['ohlc4', 'o']]) {
      expect(one(`bar.past('${name}', 0)`, flat({ [field]: null }))[4]).toBe(null)
      expect(one(`bar.ta.sma('${name}', 1)`, flat({ [field]: null }))[4]).toBe(null)                   // the page's own sums (jsRun.js)
    }
  })
  it('the parabolic SAR the bar after a missing one is a price, never 0', () => {
    expect(one('bar.ta.sar().value', flat({ h: null, l: null }))[5]).toBeGreaterThan(90)
  })
  it('the value area stops at the row that reaches its percent (ten equal rows: eight are 80%)', () => {
    const p = one('bar.ta.volumeProfile(2, 10, 80)', [{ t: 1696204800, o: 0, h: 10, l: 0, c: 10, v: 1 }])[0]
    expect(p.vah - p.val).toBeCloseTo(8, 9)
  })
  it('a session with no close is no 0% day in seasonality', () => {
    expect(one("bar.ta.seasonality('weekday').rows[4]", flat({ c: null }))[8]).toEqual({ label: 'Fri', count: 0, avgPct: null, winRate: null })
  })
  it('a flat window has no z-score, CCI or correlation, and a deviation of exactly 0', () => {
    const still = dailyStamps(30).map((ms, i) => ({ t: ms / 1000, o: 100.1, h: 100.1, l: 100.1, c: 100.1, v: 1000 + ((i * 7) % 13) }))
    expect(one("[bar.ta.zscore('close', 20), bar.ta.cci(20), bar.ta.correlation('close', 'volume', 20), bar.ta.stdev('close', 20)]", still)[29]).toEqual([null, null, null, 0])
  })
  it('a missing bar keeps the swing before the newest one (zigzag)', () => {
    const c = [100, 104, 108, 112, 110, 105, 101, 99, 103, 107, 111], bars = dailyStamps(11).map((ms, i) => ({ t: ms / 1000, o: c[i], h: i === 8 ? null : c[i], l: c[i], c: c[i], v: 1 }))
    expect(one('bar.ta.zigzag(5)', bars)[8]).toEqual({ index: 3, price: 112, isHigh: true, prevIndex: 0, prevPrice: 100 })
  })
  it('change counts back only, as bar.past does', () => {
    expect(() => one("bar.ta.change('close', -2)", flat({}))).toThrow(/counts 2 bars AHEAD/)
    expect(one("bar.ta.change('close', 0)", flat({}))[8]).toBe(0)
  })
})
