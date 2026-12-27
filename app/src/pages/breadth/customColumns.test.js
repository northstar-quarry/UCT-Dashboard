/** (owner 2026-12-06) custom metrics as Monitor columns: shading by rarity in their own history, formats. Synthetic. */
import { describe, it, expect } from 'vitest'
import { shadeOf, fmtFor, shownOf, displayFor, customCh, listable, deriveSeries, formulaValue, overSpan } from './customColumns'

const hist = Array.from({ length: 200 }, (_, i) => i)          // 0 … 199

describe('a custom column is shaded by how rare its value is in its own history', () => {
  it('the top 25 / 10 / 3% read strong, the bottom weak, the middle plain', () => {
    expect(shadeOf(199, hist)).toMatchObject({ tone: 'bull', level: 3 })
    expect(shadeOf(182, hist)).toMatchObject({ tone: 'bull', level: 2 })
    expect(shadeOf(155, hist)).toMatchObject({ tone: 'bull', level: 1 })
    expect(shadeOf(100, hist)).toBeNull()
    expect(shadeOf(1, hist)).toMatchObject({ tone: 'bear', level: 3 })
  })

  it('a lower-is-better metric reads the other way, and a signed one never shades a positive red', () => {
    expect(shadeOf(199, hist, { better: 'lower' })).toMatchObject({ tone: 'bear', level: 3 })
    const signed = Array.from({ length: 200 }, (_, i) => i - 20)   // mostly positive history
    expect(shadeOf(-19, signed, { signedZero: true })).toMatchObject({ tone: 'bear', level: 3 })
    expect(shadeOf(2, signed, { signedZero: true })?.tone).not.toBe('bear')
  })

  it('too little history shades nothing', () => {
    expect(shadeOf(5, [1, 2, 3])).toBeNull()
  })
})

describe('formats', () => {
  it('reads like the built-in columns', () => {
    expect(fmtFor('pct')(56.42)).toBe('56.4')
    expect(fmtFor('count')(1234)).toBe('1,234')
    expect(fmtFor('net')(-374)).toBe('−374')
    expect(fmtFor('ratio')(1.234)).toBe('1.23')
    expect(fmtFor('median')(0.4)).toBe('+0.40')
    expect(fmtFor('pct')(null)).toBe('')
    expect([3512345678, 412e6, 999_999, 1000, 0, null, 123.4e9].map(fmtFor('sum'))).toEqual(['3.51B', '412M', '1.00M', '1.00K', '0', '', '123B'])
    expect(listable({ id: 'abcdefabcdef', measure: 'sum', rule: { when: {} } })).toBe(false)
  })
})

describe('listable (owner 2026-12-08)', () => {
  it('a count / % / net of a condition lists its stocks; a median or mean does not', async () => {
    const { listable } = await import('./customColumns')
    const when = { cmp: [{ field: 'rsi_14' }, '<', { num: 30 }] }
    expect(listable({ id: '0123456789ab', measure: 'count', rule: { measure: 'count', when } })).toBe(true)
    expect(listable({ id: '0123456789ab', measure: 'pct', rule: { measure: 'pct', when } })).toBe(true)
    expect(listable({ id: '0123456789ab', measure: 'median', rule: { measure: 'median', of: { field: 'rsi_14' } } })).toBe(false)
    expect(listable({ id: 'nothex', measure: 'count', rule: { when } })).toBe(false)
  })
})

// (owner 2026-12-09) name answers and ✓ / ✗ / label columns
describe('name and words columns', () => {
  it('shows a name answer as it is, never as a number', () => {
    const f = displayFor('top')
    expect(f('Semiconductors')).toBe('Semiconductors')
    expect(f(null)).toBe('')
    expect(f(12)).toBe('')
  })
  it('turns a number into a check mark against its threshold', () => {
    const f = displayFor('pct', { check: ['>', 50] })
    expect(f(70)).toBe('✓')
    expect(f(44.4)).toBe('✗')
    expect(f(null)).toBe('')
  })
  it('reads the first band a value is under, else the top words (same rule as the server)', () => {
    const show = { bands: [[40, 'Risk-off'], [60, 'Neutral']], else: 'Risk-on' }
    expect([10, 40, 59.9, 60, 90].map(v => shownOf(show, v))).toEqual(['Risk-off', 'Neutral', 'Neutral', 'Risk-on', 'Risk-on'])
  })
  it('keeps the number format without show', () => {
    expect(displayFor('pct')(44.44)).toBe('44.4')
  })
  it('sizes the column for its answer', () => {
    expect(customCh('top', { n: 1 })).toBe(14)
    expect(customCh('top', { n: 3 })).toBe(24)
    expect(customCh('pct', { show: { check: ['>', 50] } })).toBe(3)
    expect(customCh('pct', { show: { bands: [[40, 'Risk-off']], else: 'Constructive' } })).toBe(12)
  })
  it('a name answer has no stock list behind its cell', () => {
    expect(listable({ id: 'abcdef123456', measure: 'top', rule: { when: {} } })).toBe(false)
  })
})

// (owner 2026-12-09) math across sessions and formulas over the Monitor's columns
describe('across sessions', () => {
  const pts = [10, 20, 30, 70, 65, 80, 30].map((v, i) => [`2026-12-0${i + 1}`, v])
  const vals = over => deriveSeries(pts, over).map(p => p[1])
  it('averages, sums and changes once enough sessions exist', () => {
    expect(vals({ avg: 3 })).toEqual([20, 40, 55, 71.6667, 58.3333])
    expect(vals({ sum: 2 })).toEqual([30, 50, 100, 135, 145, 110])
    expect(vals({ change: 1 })).toEqual([10, 10, 40, -5, 15, -50])
    expect(vals({ pct_change: 2 })).toEqual([200, 250, 116.6667, 14.2857, -53.8462])
  })
  it('counts streaks and days meeting a threshold', () => {
    expect(vals({ streak: ['>', 60] })).toEqual([0, 0, 0, 1, 2, 3, 0])
    expect(vals({ days: [3, '>', 60] })).toEqual([0, 1, 2, 3, 2])
  })
  it('ranks today among its window and flags a thrust', () => {
    expect(vals({ max: 3 })).toEqual([30, 70, 70, 80, 80])
    expect(deriveSeries([...pts.slice(0, 6)], { thrust: [4, 15, 61.5] }).map(p => p[1])).toEqual([1, 0, 0])
    const many = Array.from({ length: 30 }, (_, i) => [`d${String(i).padStart(2, '0')}`, i])
    expect(deriveSeries(many, { percentile: 20 }).at(-1)[1]).toBe(100)
  })
  it('skips sessions without a number and passes through without over', () => {
    expect(deriveSeries([['a', 1], ['b', null], ['c', 3]], { sum: 2 })).toEqual([['c', 4]])
    expect(deriveSeries(pts, null)).toBe(pts)
  })
  it('reads only the sessions it needs for today', () => {
    expect(overSpan({ avg: 10 })).toBe(10)
    expect(overSpan({ days: [5, '>', 1] })).toBe(5)
    expect(overSpan({ streak: ['>', 1] })).toBe(Infinity)
  })
  it('formats a streak whole and a change signed', () => {
    expect(displayFor('pct', null, { streak: ['>', 60] })(3)).toBe('3')
    expect(displayFor('pct', null, { change: 5 })(-2.5)).toBe('−2.50')
  })
})

describe('formula over the Monitor columns', () => {
  const row = { net_new_high_low: 50, universe_count: 2500, declining: 0 }
  const get = k => row[k]
  it('computes like the server', () => {
    expect(formulaValue({ mul: [{ div: [{ col: 'net_new_high_low' }, { col: 'universe_count' }] }, { num: 100 }] }, get)).toBe(2)
  })
  it('a missing column or division by zero is no value', () => {
    expect(formulaValue({ div: [{ col: 'net_new_high_low' }, { col: 'declining' }] }, get)).toBe(null)
    expect(formulaValue({ add: [{ col: 'vix' }, { num: 1 }] }, get)).toBe(null)
  })
})

describe('breadth of groups', () => {
  it('reads like a count, or a % when it is a share of groups', async () => {
    const { numberKind } = await import('./customColumns')
    expect(numberKind({ measure: 'groups', rule: {} })).toBe('count')
    expect(numberKind({ measure: 'groups', rule: { as: 'pct' } })).toBe('pct')
    expect(numberKind({ measure: 'pct' })).toBe('pct')
  })
})

describe('outside data in a formula (step 5)', () => {
  it('reads a series by its key and never treats the ticker as a formula', async () => {
    const { formulaValue, readsSeries } = await import('./customColumns')
    const expr = { div: [{ series: 'XLK' }, { series: 'SPY' }] }
    expect(formulaValue(expr, k => ({ 'series:XLK': 30, 'series:SPY': 60 })[k])).toBe(0.5)
    expect(formulaValue({ series: 'XLK' }, () => null)).toBe(null)
    expect(readsSeries(expr)).toBe(true)
    expect(readsSeries({ sub: [{ col: 'vix' }, { num: 1 }] })).toBe(false)
  })
})

describe('shading outside data (owner 2026-12-10)', () => {
  const hist = Array.from({ length: 200 }, (_, i) => i)          // 0..199
  it('neutral columns mark rarity without a good / bad color', async () => {
    const { shadeOf } = await import('./customColumns')
    expect(shadeOf(199, hist, { better: 'neutral' })).toMatchObject({ tone: 'neutral', level: 3, high: true })
    expect(shadeOf(100, hist, { better: 'neutral' })).toBe(null)
  })
  it('a known level is at least Strong even when not rare', async () => {
    const { shadeOf, shadeWords } = await import('./customColumns')
    const s = shadeOf(120, hist, { better: 'lower', floors: { high: 110 } })
    expect(s).toMatchObject({ tone: 'bear', level: 2, high: true, floor: 110 })
    expect(shadeWords(s, {})).toBe('Strong high: past 110 (bearish)')
    expect(shadeOf(35, [], { better: 'lower', floors: { high: 30 } })).toMatchObject({ tone: 'bear', level: 2 })
  })
  it('a trending series is ranked against the sessions before each day, not all of history', async () => {
    const { shadeOf, rankBase, shadeWords } = await import('./customColumns')
    // a rising series in a swing: at today's dip it still sits above most of its decades (high against all history),
    // but against the last 3 years it is an ordinary day
    const pts = Array.from({ length: 1951 }, (_, i) => [`d${String(i).padStart(5, '0')}`, i + 400 * Math.sin(2 * Math.PI * i / 200)])
    const all = pts.map(p => p[1]).sort((a, b) => a - b)
    const day = pts[1950]
    expect(shadeOf(day[1], all, {})).toMatchObject({ high: true, level: 1 })
    const base = rankBase(pts, all, 756, day[0], new Map())
    expect(base).toHaveLength(756)
    expect(shadeOf(day[1], base, {})).toBeNull()
    expect(rankBase(pts, all, null, day[0])).toBe(all)
    expect(shadeWords({ tone: 'bull', level: 3, high: true }, { window: 756 })).toBe('Extreme high: top 3% of the last 3 years (bullish)')
  })
})
