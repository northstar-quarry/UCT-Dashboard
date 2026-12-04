import { describe, expect, it } from 'vitest'
import {
  rsi, distanceFromMa, drawdown, conditionFlags, evaluate, episodes, forwardReturn, worstAfter,
  returnStats, alignedPaths, percentileOf, rawKeysFor, computeMeasures, likeTodayConditions, fmtMeasure,
  MEASURES,
} from './labMath'
import { mergeAnswers, labRequests } from './useLabHistory'

describe('labMath · derived series', () => {
  it('RSI is 100 on a steady rise and near 0 on a steady fall', () => {
    const up = Array.from({ length: 30 }, (_, i) => 100 + i)
    const down = Array.from({ length: 30 }, (_, i) => 100 - i)
    expect(rsi(up, 14).at(-1)).toBe(100)
    expect(rsi(down, 14).at(-1)).toBeLessThan(1)
    expect(rsi(up, 14)[13]).toBeNull()
    expect(rsi(up, 14)[14]).not.toBeNull()
  })

  it('distance from the average and drawdown are percentages', () => {
    const v = [10, 10, 10, 11]
    expect(distanceFromMa(v, 2).at(-1)).toBeCloseTo((11 / 10.5 - 1) * 100)
    expect(drawdown([100, 120, 90, 120])).toEqual([0, 0, -25, 0])
  })

  it('every measure names only real columns', () => {
    expect(rawKeysFor(['sp_rsi14', 'net_hi_lo'])).toEqual(['hi_ratio', 'lo_ratio', 'sp500_close'])
    const ids = MEASURES.map(m => m.id)
    expect(new Set(ids).size).toBe(ids.length)
    // count series stay out (coverage-scaled before 2026)
    expect(ids).not.toContain('new_52w_highs')
    expect(ids).not.toContain('mcclellan_osc')
  })
})

describe('labMath · conditions and episodes', () => {
  it('ops: above, below, between, crosses', () => {
    const v = [1, 5, 9, 3]
    expect(conditionFlags({ op: 'above', value: 4 }, v)).toEqual([false, true, true, false])
    expect(conditionFlags({ op: 'between', value: 6, value2: 2 }, v)).toEqual([false, true, false, true])
    expect(conditionFlags({ op: 'crossesAbove', value: 4 }, v)).toEqual([false, true, false, false])
    expect(conditionFlags({ op: 'crossesBelow', value: 4 }, v)).toEqual([false, false, false, true])
  })

  it('ANDs conditions, and `within` lets a reset come first', () => {
    const m = { a: [0, 0, 9, 0, 0], b: [0, 0, 0, 0, 9] }
    const conds = [{ measure: 'a', op: 'above', value: 5 }, { measure: 'b', op: 'above', value: 5 }]
    expect(evaluate(conds, m, 5)).toEqual([false, false, false, false, false])
    expect(evaluate(conds, m, 5, { within: 2 })).toEqual([false, false, false, false, true])
    expect(evaluate([], m, 3)).toEqual([false, false, false])
  })

  it('episodes keep the first day of each run, spaced by the gap', () => {
    const f = [true, true, false, true, false, false, true]
    expect(episodes(f, 3)).toEqual([0, 3, 6])
    expect(episodes(f, 4)).toEqual([0, 6])
  })
})

describe('labMath · what followed', () => {
  const price = [100, 110, 90, 120, 130]
  it('forward return, worst dip, stats', () => {
    expect(forwardReturn(price, 0, 3)).toBeCloseTo(20)
    expect(forwardReturn(price, 3, 5)).toBeNull()
    expect(worstAfter(price, 0, 3)).toBeCloseTo(-10)
    const s = returnStats([2, -1, 4, null])
    expect(s).toMatchObject({ n: 3, median: 2, worst: -1, best: 4 })
    expect(s.shareHigher).toBeCloseTo(2 / 3)
  })

  it('aligned paths rebase each episode to day 0', () => {
    const a = alignedPaths(price, [1, 2], 1, 1)
    expect(a.offsets).toEqual([-1, 0, 1])
    expect(a.paths[0][1]).toBe(0)
    expect(a.paths[1][2]).toBeCloseTo((120 / 90 - 1) * 100)
    expect(a.count).toEqual([2, 2, 2])
  })

  it('percentile and like-today bands', () => {
    expect(percentileOf([1, 2, 3, 4], 2)).toBe(0.5)
    const conds = likeTodayConditions({ pct_above_50sma: [null, 40], sp_rsi14: [50], vix: [] })
    expect(conds).toEqual([
      { measure: 'pct_above_50sma', op: 'between', value: 32, value2: 48 },
      { measure: 'sp_rsi14', op: 'between', value: 44, value2: 56 },
    ])
  })

  it('formats with sign and unit', () => {
    expect(fmtMeasure('sp_vs50', 2.25)).toBe('+2.3%')
    expect(fmtMeasure('sp_vs50', -1)).toBe('−1.0%')
    expect(fmtMeasure('vix', null)).toBe('—')
  })

  it('computeMeasures derives from raw columns', () => {
    const out = computeMeasures(['net_hi_lo'], { hi_ratio: [3, null], lo_ratio: [1, 1] })
    expect(out.net_hi_lo).toEqual([2, null])
  })
})

describe('useLabHistory · requests and merge', () => {
  it('splits into chunks of 8 keys', () => {
    const keys = Array.from({ length: 10 }, (_, i) => `k${i}`)
    expect(labRequests(keys, '2026-12-02')).toHaveLength(2)
  })
  it('merges answers on date', () => {
    const m = mergeAnswers([
      { dates: ['2026-01-02', '2026-01-05'], series: { a: [1, 2] } },
      { dates: ['2026-01-05', '2026-01-06'], series: { b: [3, 4] } },
    ])
    expect(m.dates).toEqual(['2026-01-02', '2026-01-05', '2026-01-06'])
    expect(m.series).toEqual({ a: [1, 2, null], b: [null, 3, 4] })
  })
})

describe('labCharts', () => {
  it('the middle-half band stacks on the lower quartile even when it is negative', async () => {
    const { pathOption, regimeOption } = await import('./labCharts')
    const chrome = { axis: '#888', grid: '#333', label: '#ccc', heading: '#fff', tooltipBg: '#000', tooltipBorder: '#333' }
    const opt = pathOption({ aligned: { offsets: [0, 1], paths: [], median: [0, 1], lo: [-2, -3], hi: [1, 2] }, base: [0, 0.5] }, chrome)
    const stacked = opt.series.filter(s => s.stack === 'iqr')
    expect(stacked).toHaveLength(2)
    // ECharts' default 'samesign' stacks a positive band on 0, not on a negative lower quartile
    expect(stacked.every(s => s.stackStrategy === 'all')).toBe(true)
    // the regime map hides ECharts' own brush icons, and keeps per-dot colours (no large mode)
    const r = regimeOption({ points: [[1, 2, 3, '2020-01-02']], today: [1, 2], trail: [], xLabel: 'x', yLabel: 'y', fmtX: String, fmtY: String, colourLabel: 'c' }, chrome)
    expect(r.toolbox.show).toBe(false)
    expect(r.series[0].large).toBe(false)
  })
})
