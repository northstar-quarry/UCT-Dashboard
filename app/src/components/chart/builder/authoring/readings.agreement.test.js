// ⭐ Design A4: THE AGREEMENT ORACLE. Every catalogue reading's shape must produce exactly the marks of a reference
// formula written BY HAND for what its chip says, run through headless compute on fixed bars. A chip whose words the
// reference contradicts fails (the Deepvue IM066 class). The references are typed text, independent of the catalogue's
// s-expressions. Mutants that must turn this red: swap close[1]/high[1] in a gap shape; make "inclusive" add [1];
// delete any entry (the reference table names every A1 variant).
import { describe, it, expect } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { computeHeadless } from '../../engine/headlessCompute'
import { referenceBars, referenceOptions } from '../../engine/referenceSeries'
import { READINGS_CATALOGUE, patternOf, fillShape } from './readings'

// sample binds: X = close, n = 3, F = sma, A = open, B = close[1]
const SAMPLE = { X: { type: 'series', name: 'close' }, A: { type: 'series', name: 'open' },
  B: { type: 'offset', value: 1, args: [{ type: 'series', name: 'close' }] }, F: 'sma', n: 3 }
const REFERENCE = {
  'gap_reference.pct.prior_close': '(open - close[1]) / close[1]',
  'gap_reference.pct.prior_high': '(open - high[1]) / high[1]',
  'gap_reference.pct.prior_low': '(open - low[1]) / low[1]',
  'gap_reference.diff.prior_close': 'open - close[1]',
  'gap_reference.diff.prior_high': 'open - high[1]',
  'gap_reference.above.prior_close': 'open > close[1]',
  'gap_reference.above.prior_high': 'open > high[1]',
  'gap_reference.below.prior_low': 'open < low[1]',
  'gap_reference.below.prior_close': 'open < close[1]',
  'avg_type.avg.sma': 'sma(close, 3)',
  'avg_type.avg.ema': 'ema(close, 3)',
  'avg_type.avg.wma': 'wma(close, 3)',
  'cross_vs_above.up.above': 'close > sma(close, 3)',
  'cross_vs_above.up.cross': 'close > sma(close, 3) && close[1] <= sma(close, 3)[1]',
  'cross_vs_above.down.below': 'close < sma(close, 3)',
  'cross_vs_above.down.cross': 'close < sma(close, 3) && close[1] >= sma(close, 3)[1]',
  'close_vs_touch.up.close': 'close > sma(close, 3)',
  'close_vs_touch.up.touch': 'high > sma(close, 3)',
  'close_vs_touch.down.close': 'close < sma(close, 3)',
  'close_vs_touch.down.touch': 'low < sma(close, 3)',
  'atr_type.atr.wilder': 'rma(max(high - low, max(abs(high - close[1]), abs(low - close[1]))), 3)',
  'atr_type.atr.sma': 'sma(max(high - low, max(abs(high - close[1]), abs(low - close[1]))), 3)',
  'bars_vs_days.hi.bars': 'highest(close, 3)',
  'bars_vs_days.lo.bars': 'lowest(close, 3)',
  'window_inclusive.hi.exclusive': 'highest(close[1], 3)',
  'window_inclusive.hi.inclusive': 'highest(close, 3)',
  'window_inclusive.lo.exclusive': 'lowest(close[1], 3)',
  'window_inclusive.lo.inclusive': 'lowest(close, 3)',
  'new_high_basis.nh.close_over_highs': 'close > highest(high[1], 3)',
  'new_high_basis.nh.high_over_highs': 'high > highest(high[1], 3)',
  'new_high_basis.nh.close_over_closes': 'close > highest(close[1], 3)',
  'rising_basis.up.each_bar': 'close > close[1] && close[1] > close[2] && close[2] > close[3]',
  'rising_basis.up.net': 'close > close[3]',
  'percent_base.pct.of_reference': '(open - close[1]) / close[1] * 100',
  'percent_base.pct.of_current': '(open - close[1]) / open * 100',
}

// fixed bars: the engine's own reference series (seeded, with gaps)
const BARS = referenceBars()
const OPTS = referenceOptions()
const defOf = (ast) => ({ meta: { name: 't' }, compute: { kind: 'ast', ast }, plots: [{ key: 'v', style: 'line' }] })
const marks = (ast) => {
  const out = computeHeadless(defOf(ast), BARS, OPTS)
  const o = out.outputs.find((x) => x.key === 'v')
  return Array.from(o.values).map((v) => (Number.isFinite(v) ? Number(v.toFixed(9)) : (v === true ? 1 : v === false ? 0 : null)))
}

describe('agreement oracle', () => {
  const rows = READINGS_CATALOGUE.flatMap((e) => e.variants.filter((v) => v.shape).map((v) => [`${e.id}.${v.form}.${v.key}`, v]))
  it('every shaped variant has a hand reference (a new reading needs one)', () => {
    expect(rows.map(([k]) => k).sort()).toEqual(Object.keys(REFERENCE).sort())
  })
  it.each(rows)('%s marks what its chip says', (key, v) => {
    const ref = parseFormula(REFERENCE[key])
    expect(ref.ok, REFERENCE[key]).toBe(true)
    const tree = fillShape(patternOf(v.shape), SAMPLE)
    const a = marks(tree)
    const b = marks(ref.ast)
    expect(a.length).toBe(b.length)
    // the reading must have marks to agree on (an all-empty column would agree vacuously)
    expect(a.some((x) => x !== null && x !== 0)).toBe(true)
    // compared where both are past their warm-up (a window's first bars are empty in one spelling, 0 in another)
    const both = a.map((x, i) => [x, b[i]]).filter(([x, y]) => x !== null && y !== null)
    expect(both.length).toBeGreaterThan(a.length * 0.9)
    expect(both.filter(([x, y]) => x !== y).length).toBe(0)
  })
})
