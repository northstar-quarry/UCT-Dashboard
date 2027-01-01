import { describe, it, expect } from 'vitest'
import { criteriaColumns, historyCriteriaColumns, columnsToFetch, scanColumnsFor, defaultColsFor, specKey } from './scanColumns'
import { parseAmount, showAmount } from './scanLibrary'

const META = {
  market_cap: { key: 'market_cap', label: 'Market Cap', type: 'range', unit: '$', column: 'market_cap' },
  adr_pct: { key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%', column: 'adr_pct' },
  adr_pct_1w: { key: 'adr_pct_1w', label: 'ADR % (5-day)', type: 'range', unit: '%', column: 'adr_pct_1w' },
  ema20_rising: { key: 'ema20_rising', label: 'EMA20 Rising', type: 'bool', column: 'ema20_rising' },
  close_cv_pct: { key: 'close_cv_pct', label: 'Close Tightness (CV)', type: 'range', unit: '%', column: 'close_cv_pct' },
  uct_composite: { key: 'uct_composite', label: 'UCT Composite', type: 'range', column: 'uct_composite' },
}

describe('a scan’s criteria become its first-open columns (owner 11-28)', () => {
  const spec = {
    filters: [
      { key: 'market_cap', op: 'gte', min: 2e9 },
      { key: 'ema20_rising', op: 'eq', value: 1 },
      { key: 'adr_pct_1w', op: 'lt_col', other: 'adr_pct' },
      { key: 'close_cv_pct', op: 'lte', max: 1.5 },
      { key: 'security_type', op: 'in', values: ['stock'] },
    ],
    sort: { key: 'close_cv_pct', dir: 'asc' },
  }
  const crit = criteriaColumns(spec, META)

  it('reuses a watchlist column when one shows the same value', () => {
    expect(crit[0]).toMatchObject({ key: 'mcap', filterKey: 'market_cap' })
  })
  it('a yes/no criterion and a field-vs-field one are ✓ columns', () => {
    expect(crit[1].scan).toMatchObject({ check: true, label: 'EMA20 Rising' })
    expect(crit[2].scan).toMatchObject({ check: true, label: 'ADR % (5-day) below ADR %' })
  })
  it('any other measured criterion is a value column fetched with the scan', () => {
    expect(crit[3]).toMatchObject({ key: 'sc:close_cv_pct', column: 'close_cv_pct' })
    expect(columnsToFetch(crit)).toEqual(['close_cv_pct'])
  })
  it('a scope filter (security type) is never a column', () => {
    expect(crit.some((c) => String(c.key).includes('security_type'))).toBe(false)
  })
  it('cells: ✓ for every listed stock, the measured value otherwise', () => {
    const cols = scanColumnsFor(crit, [{ ticker: 'abc', close_cv_pct: 1.234 }, { ticker: 'XYZ', close_cv_pct: null }])
    expect(cols['sc:ema20_rising'].cells).toEqual({ ABC: true, XYZ: true })
    expect(cols['sc:close_cv_pct'].cells.ABC.v).toBeCloseTo(1.234)
    expect(cols['sc:close_cv_pct'].cells.XYZ).toBeUndefined()
    expect(cols['sc:close_cv_pct'].fmt).toBeUndefined()
  })
  it('default columns: base columns then each criterion; the scan’s own sort leads', () => {
    const d = defaultColsFor(spec, crit)
    expect(d.order).toEqual(['flag', 'sym', 'chg', 'price', 'mcap', 'sc:ema20_rising', 'sc:adr_pct_1w:lt_col:adr_pct', 'sc:close_cv_pct'])
    expect(d.sort).toEqual({ key: 'sc:close_cv_pct', dir: 'asc' })
  })
  it('a ranked scan sorts by its ranking column; no sort falls back to % change', () => {
    const ranked = { filters: [], rank: { criteria: [{ key: 'uct_composite' }], top_n: 50 } }
    const rc = criteriaColumns(ranked, META)
    expect(defaultColsFor(ranked, rc).sort).toEqual({ key: 'sc:uct_composite', dir: 'desc' })
    expect(defaultColsFor({ filters: [] }, []).sort).toEqual({ key: 'chg', dir: 'desc' })
  })
  it('specKey ignores key order', () => {
    expect(specKey({ filters: [{ op: 'gte', key: 'a', min: 1 }] })).toBe(specKey({ filters: [{ key: 'a', min: 1, op: 'gte' }] }))
  })
})

// 2027-01-01: "Green Line Breakout" on June 15, 2012 read `advancing-structure, green-line-breakout`, cut off before the
// breakout: the codes are the server's, the names are in the filter's own answers.
describe('a set answer is said as the filter says it', () => {
  const has = (...pairs) => [{ label: 'Any' }, ...pairs.map(([value, label]) => ({ label, op: 'contains', value }))]
  const is = (...pairs) => [{ label: 'Any' }, ...pairs.map(([value, label]) => ({ label, op: 'eq', value }))]
  const WORDS = {
    base_structure: { key: 'base_structure', label: 'Base Structure', type: 'enum', column: 'base_matches',
      presets: has([',green-line-breakout,', 'Green Line Breakout'], [',advancing-structure,', 'Advancing Structure'], [',darvas-box,', 'Darvas Box']) },
    candle_type: { key: 'candle_type', label: 'Candle Type', type: 'enum', column: 'candle_matches', presets: has([',hammer,', 'Hammer'], [',doji,', 'Doji']) },
    candle_weekly: { key: 'candle_weekly', label: 'Weekly Candle', type: 'enum', column: 'candle_weekly', presets: is(['abandoned-baby-bullish', 'Abandoned Baby (Bull)']) },
    ma_stack: { key: 'ma_stack', label: 'MA Stack', type: 'enum', column: 'ma_stack', presets: is(['full-bull', 'Full bull'], ['bear', 'Bear']) },
    earnings_session: { key: 'earnings_session', label: 'Earnings Session', type: 'enum', column: 'earnings_session', presets: is(['bmo', 'Before the open']) },
    vars_state: { key: 'vars_state', label: 'VARS', type: 'enum', column: 'vars_state', presets: is(['Strong, rising', 'Strong, rising']) },
  }
  const cell = (make, filter, stored) => {
    const c = make({ filters: [filter] }, WORDS).find((x) => x.filterKey === filter.key)
    return scanColumnsFor([c], [{ ticker: 'AAA', [c.column]: stored }])[c.key].cells.AAA
  }
  const BOTH = [['today', criteriaColumns], ['a past day', historyCriteriaColumns]]

  it.each(BOTH)('%s: several at once, the one the scan asks for first, all of them on hover', (_, make) => {
    const glb = { key: 'base_structure', op: 'contains', value: ',green-line-breakout,' }
    expect(cell(make, glb, ',advancing-structure,darvas-box,green-line-breakout,')).toEqual({ v: null,
      t: 'Green Line Breakout, Advancing Structure, Darvas Box', title: 'Green Line Breakout, Advancing Structure, Darvas Box' })
    expect(cell(make, { key: 'base_structure', op: 'in', values: [',darvas-box,', ',green-line-breakout,'] }, ',advancing-structure,darvas-box,').t).toBe('Darvas Box, Advancing Structure')
    expect(cell(make, { key: 'candle_type', op: 'contains', value: ',hammer,' }, ',doji,hammer,').t).toBe('Hammer, Doji')
  })
  it.each(BOTH)('%s: one code is its name; a column with words of its own keeps them', (_, make) => {
    expect(cell(make, { key: 'candle_weekly', op: 'eq', value: 'abandoned-baby-bullish' }, 'abandoned-baby-bullish')).toEqual({ v: null, t: 'Abandoned Baby (Bull)' })
    expect(cell(make, { key: 'earnings_session', op: 'eq', value: 'bmo' }, 'bmo').t).toBe('BMO')
    expect(cell(make, { key: 'vars_state', op: 'eq', value: 'Strong, rising' }, 'Strong, rising')).toEqual({ v: null, t: 'Strong, rising' }) // words with a comma are not a list
  })
  it('a past day: a criterion that is a watchlist column today says its name too', () => {
    expect(cell(historyCriteriaColumns, { key: 'ma_stack', op: 'eq', value: 'full-bull' }, 'full-bull').t).toBe('Full bull')
  })
  it.each(BOTH)('%s: a code the filter has no name for is still said, never a blank', (_, make) => {
    const glb = { key: 'base_structure', op: 'contains', value: ',green-line-breakout,' }
    expect(cell(make, glb, ',next-years-shape,green-line-breakout,').t).toBe('Green Line Breakout, Next years shape')
    expect(cell(make, { key: 'candle_weekly', op: 'eq', value: 'x' }, 'new-candle').t).toBe('New candle')
    expect(cell(make, glb, ',,').t).toBe('—') // read, and none of them
    expect(scanColumnsFor(make({ filters: [glb] }, {}).filter((c) => c.filterKey === glb.key), [{ ticker: 'AAA', base_structure: ',green-line-breakout,' }])['sc:base_structure'].cells.AAA.t)
      .toBe(',green-line-breakout,') // before the registry has loaded: what is stored
  })
  it('a list of several gets the room a name needs', () => {
    const width = (key) => criteriaColumns({ filters: [{ key, op: 'eq', value: 'x' }] }, WORDS)[0].scan.width
    expect([width('base_structure'), width('candle_type'), width('candle_weekly')]).toEqual([150, 150, 110])
  })
})

describe('a heading fits its column', () => {
  const widths = (...fs) => criteriaColumns({ filters: fs.map((f) => ({ key: f.key, op: 'eq', value: 1, ...f.asked })) }, Object.fromEntries(fs.map((f) => [f.key, { column: f.key, ...f }]))).map((c) => [c.scan.short, c.scan.width])
  it('a short one keeps the usual width, a longer one gets its room, past 132px it ends in "…"', () => {
    expect(widths(
      { key: 'zz_up', label: 'RS Up', type: 'bool' }, { key: 'zz_inside', label: 'Inside Day', type: 'bool' }, { key: 'zz_sma', label: 'SMA200 Rising', type: 'bool' }, { key: 'zz_before', label: 'RS New High Before Price', type: 'bool' },
      { key: 'zz_n', label: 'Beta', type: 'range' }, { key: 'zz_cycle', label: 'Cash Conversion Cycle', type: 'range' },
      { key: 'zz_word', label: 'Mood', type: 'enum' }, { key: 'zz_words', label: 'The Mood of the Next Open', type: 'enum' },
    )).toEqual([['RS Up', 78], ['Inside Day', 81], ['SMA200 Rising', 98], ['RS New High Before Price', 132], ['Beta', 80], ['Cash Conversion Cycle', 132], ['Mood', 110], ['The Mood of the Next Open', 132]])
  })
  it('one measure against another is named by the first; a list of shapes keeps its 150', () => {
    expect(widths({ key: 'zz_atr', label: 'Average True Range', type: 'range', asked: { op: 'lt_col', other: 'zz_b' } })).toEqual([['Average True Range', 127]])
    expect(widths({ key: 'zz_shape', label: 'Shape', type: 'enum', presets: [{ op: 'contains', value: ',a,' }] })).toEqual([['Shape', 150]])
  })
})

describe('builder amounts', () => {
  it('parses what a member types', () => {
    expect(parseAmount('20M')).toBe(20e6)
    expect(parseAmount('$2B')).toBe(2e9)
    expect(parseAmount('25%')).toBe(25)
    expect(parseAmount('1,500')).toBe(1500)
    expect(parseAmount('-3.5')).toBe(-3.5)
    expect(parseAmount('abc')).toBeNull()
    expect(parseAmount('')).toBeNull()
  })
  it('shows stored dollars the way they were typed', () => {
    expect(showAmount(2e9, '$')).toBe('2B')
    expect(showAmount(20e6, '$')).toBe('20M')
    expect(showAmount(3.5, '%')).toBe('3.5')
  })
})
