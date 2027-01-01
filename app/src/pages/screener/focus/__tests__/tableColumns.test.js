// Which columns a Results table has, and how wide they are.
import { describe, expect, test } from 'vitest'
import { COLUMN_DEFS } from '../../columnDefs'
import { MAX_COLUMNS, cleanColumns, columnGroups, columnsForScreen, describeColumns, moveColumn, sortShownAs, tableLayout } from '../tableColumns'

const meta = {
  categories: [{ key: 'descriptive', label: 'Descriptive' }, { key: 'technical', label: 'Technical' }, { key: 'none', label: 'Empty' }],
  filters: [
    { key: 'sector', label: 'Sector', type: 'enum', category: 'descriptive', column: 'sector' }, { key: 'price', label: 'Price', type: 'range', category: 'descriptive', column: 'price' },
    { key: 'adr_pct', label: 'ADR %', type: 'range', category: 'technical', column: 'adr_pct' }, { key: 'rs_rank', label: 'RS Rank', type: 'range', category: 'technical', column: 'rs_rank' },
    { key: 'above_50sma', label: 'Above 50 SMA', type: 'bool', category: 'technical', column: 'above_50sma' },
    { key: 'base_structure', label: 'Base Structure', type: 'enum', category: 'technical', column: 'base_matches' }],
  views: [{ key: 'overview', label: 'Overview', columns: ['ticker', 'company', 'price', 'prev_day_high'] }], picker_hidden: ['adr_pct'],
}

describe('a kept list of columns', () => {
  test('a name this build does not have never reaches the server, and each column is there once', () => {
    expect(cleanColumns(['price', 'gone_column', 'price', 'ticker', 7, 'toString', 'adr_pct'])).toEqual(['price', 'adr_pct'])
    expect([cleanColumns(null), cleanColumns([]), cleanColumns(['gone_column'])]).toEqual([null, null, null])
    expect(cleanColumns(Object.keys(COLUMN_DEFS))).toHaveLength(MAX_COLUMNS)
  })
  test('a list of codes is shown by the column that says it in words', () => {
    expect(cleanColumns(['base_structure', 'candle_type'])).toEqual(['base_render', 'candle_label'])
  })
})

describe('columns nobody chose follow the screen', () => {
  test('the number a screen is about stands right after the one it is sorted by', () => {
    const near = { filters: [{ key: 'above_50sma', op: 'eq', value: 1 }, { key: 'base_pivot_dist_pct', op: 'between', min: -5, max: 0 }], sort: { key: 'rs_rank', dir: 'desc' } }
    const bases = { ...meta, views: [{ key: 'bases', label: 'Bases', columns: ['ticker', 'company', 'base_render', 'price', 'base_pivot_px', 'base_pivot_dist_pct'] }] }
    expect(columnsForScreen({ ...near, view: 'bases' }, bases)).toEqual(['price', 'chg_pct_1d', 'rs_rank', 'base_pivot_dist_pct', 'base_render', 'base_pivot_px'])
    expect(columnsForScreen(near, meta).slice(0, 4)).toEqual(['price', 'chg_pct_1d', 'rs_rank', 'base_pivot_dist_pct'])
    const flat = pivot => ({ ...bases, filters: meta.filters.map(f => (f.key === 'base_structure' ? { ...f, presets: [{ op: 'contains', value: ',flat-base,', ...pivot }] } : f)) })
    const pattern = { filters: [{ key: 'base_structure', op: 'contains', value: ',flat-base,' }], sort: { key: 'rs_rank', dir: 'desc' }, view: 'bases' }
    expect(columnsForScreen(pattern, flat({ pivot: true }))[3]).toBe('base_pivot_dist_pct')
    expect(columnsForScreen(pattern, flat({}))[3]).toBe('base_render')
    const growth = { filters: [{ key: 'rs_rank', op: 'gte', min: 80 }, { key: 'dollar_vol_30d', op: 'gte', min: 20000000 }, { key: 'eps_yoy_last', op: 'gte', min: 25 }], sort: { key: 'rs_rank', dir: 'desc' } }
    expect(columnsForScreen(growth, meta)[3]).toBe('eps_yoy_last')
  })
  test('what it ranks by, sorts by and compares comes first; a rule with one answer has no column', () => {
    const spec = {
      filters: [{ key: 'above_50sma', op: 'eq', value: 1 }, { key: 'sector', op: 'in', values: ['Technology'] }, { key: 'universe', op: 'eq', value: 'uct' }],
      logic: { all: [{ key: 'adr_pct', op: 'gte', min: 4 }, { any: [{ key: 'gross_margin', op: 'gt_col', other: 'op_margin' }] }, { not: { key: 'pe_fwd', op: 'gt', min: 40 } }] },
      sort: { key: 'dollar_vol_30d', dir: 'desc' }, rank: { criteria: [{ key: 'rev_growth' }] } }
    expect(columnsForScreen(spec, meta)).toEqual(['price', 'chg_pct_1d', 'rev_growth', 'dollar_vol_30d', 'adr_pct', 'gross_margin', 'op_margin', 'pe_fwd'])
  })
  test('a short screen is filled up, and two sectors are worth a column', () => {
    expect(columnsForScreen({ filters: [{ key: 'sector', op: 'in', values: ['Technology', 'Energy'] }], sort: { key: 'rs_rank' } }, meta))
      .toEqual(['price', 'chg_pct_1d', 'rs_rank', 'sector', 'vol_ratio', 'market_cap', 'industry'])
    expect(columnsForScreen(null, null)).toEqual(['price', 'chg_pct_1d', 'rs_rank', 'vol_ratio', 'market_cap', 'industry'])
  })
  test('a screen with a view of its own shows the columns picked for it, and never the raw score it is ordered by', () => {
    const views = [{ key: 'rs_leaders', columns: ['ticker', 'company', 'price', 'chg_pct_1d', 'rs_rank', 'rs_setup', 'adr_pct', 'rs_flag', 'pct_vs_ema8', 'pct_vs_ema21', 'market_cap', 'vol_ratio'] }]
    const spec = { filters: [{ key: 'gross_margin', op: 'gte', min: 1 }], view: 'rs_leaders', sort: { key: 'rs_rating_score', dir: 'desc' } }
    expect(columnsForScreen(spec, { ...meta, views })).toEqual(['price', 'chg_pct_1d', 'rs_rank', 'rs_setup', 'adr_pct', 'rs_flag', 'pct_vs_ema8', 'pct_vs_ema21', 'market_cap', 'vol_ratio'])
    expect(columnsForScreen({ ...spec, view: 'overview' }, meta)).toEqual(['price', 'chg_pct_1d', 'rs_rank', 'gross_margin', 'vol_ratio', 'market_cap', 'industry'])
    expect([sortShownAs(spec.sort), sortShownAs(null)]).toEqual([{ key: 'rs_rank', dir: 'desc' }, null])
  })
})

test('words read from the left, numbers from the right', () => {
  const rows = [{ prev_day_high: null, next_earnings_date: null }, { prev_day_high: 12, next_earnings_date: '2026-12-30' }]
  expect(describeColumns(['sector', 'price', 'company', 'base_render', 'prev_day_high', 'next_earnings_date'], meta, rows).filter(c => c.text).map(c => c.key))
    .toEqual(['sector', 'company', 'base_render', 'next_earnings_date'])
})

// 2027-01-01: a member who added "MA Stack" or "Engine Pat" read `full-bull` and `liquid_leader_filter`.
test('a set answer is said in its filter\'s words', () => {
  const set = (key, column, op, ...pairs) => ({ key, label: key, type: 'enum', category: 'technical', column, presets: [{ label: 'Any' }, ...pairs.map(([value, label]) => ({ label, op, value }))] })
  const m = { filters: [set('ma_stack', 'ma_stack', 'eq', ['full-bull', 'Full bull']), set('candle_weekly', 'candle_weekly', 'eq', ['hammer', 'Hammer']),
    set('pattern_engine_id', 'pattern_engine_ids', 'contains', [',liquid_leader_filter,', 'Liquid Leader Filter'], [',pennant,', 'Pennant']), { key: 'price', type: 'range', column: 'price' }] }
  const [stack, weekly, engine, price] = describeColumns(['ma_stack', 'candle_weekly', 'pattern_engine_ids', 'price'], m)
  expect([stack.say('full-bull', {}), stack.say(null, {}), stack.say('new-kind', {})]).toEqual(['Full bull', '—', 'New kind'])
  expect([weekly.say('hammer', {}), weekly.say('hammer', { candle_weekly_label: 'Hammer (forming)' })]).toEqual(['Hammer', 'Hammer (forming)'])
  expect([engine.say(',liquid_leader_filter,pennant,', {}), engine.say(null, {})]).toEqual(['Liquid Leader Filter, Pennant', '—'])
  expect(price.say).toBeUndefined()
})

test('moving a column', () => {
  const keys = ['a', 'b', 'c', 'd']
  expect([moveColumn(keys, 'a', 2), moveColumn(keys, 'd', 0), moveColumn(keys, 'b', 1), moveColumn(keys, 'c', 99), moveColumn(keys, 'x', 0)].map(k => k.join('')))
    .toEqual(['bcad', 'dabc', 'abcd', 'abdc', 'abcd'])
})

test('a width of its own is kept; the rest share the room and grow with the text size', () => {
  const l = tableLayout([{ key: 'price', label: 'Price' }, { key: 'rs_rank', label: 'RS' }], { price: 200 }, { logos: true })
  expect(l.cols).toBe('calc(104px * var(--scr-size, 1)) 200px minmax(calc(48px * var(--scr-size, 1)), 1fr)')
  expect(l.min).toBe('calc(152px * var(--scr-size, 1) + 200px)')
  expect(tableLayout([{ key: 'price', label: 'Price' }], { price: 9999 }).cols).toContain(' 480px')
  // the setup's words, after the symbol, have twice a column's share until they are given a width
  expect(tableLayout([{ key: 'price', label: 'Price' }], {}, { setup: true }).cols).toMatch(/^calc\(\d+px \* var\(--scr-size, 1\)\) minmax\(calc\(86px \* var\(--scr-size, 1\)\), 2fr\) minmax\(calc\(72px \* var\(--scr-size, 1\)\), 1fr\)$/)
  expect(tableLayout([{ key: 'price', label: 'Price' }], { setup: 150 }, { setup: true }).cols).toContain(') 150px minmax(')
})

describe('what the chooser offers', () => {
  test('every column once, under the filters\' own groups; what the server keeps off the list only when it is shown', () => {
    const plain = columnGroups(meta).map(g => [g.label, g.columns.map(c => c.label)])
    expect(plain).toEqual([['Descriptive', ['Sector', 'Price']], ['Technical', ['RS Rank', 'Above 50-day avg', 'Base Structure']], ['More', ['Company', 'Previous day’s high']]])
    expect(columnGroups(meta, ['adr_pct'])[1].columns.map(c => c.key)).toContain('adr_pct')
  })
  test('a column shown now is in the list even when nothing else names it', () => {
    expect(columnGroups(meta, ['rs_rating_ibd']).at(-1).columns.map(c => c.key)).toContain('rs_rating_ibd')
  })
})

test("a heading's tip says the column's name, then what it means", () => {
  const rising = { key: 'sma200_rising', label: 'SMA200 Rising', type: 'bool', category: 'technical', column: 'sma200_rising', description: 'Yes when the average stands above its own value 20 sessions earlier.' }
  const tip = (key, m = { filters: [rising, { key: 'vol_up_run', label: 'Rising-Volume Run', type: 'range' }] }) => describeColumns([key], m)[0].title
  expect(tip('sma200_rising')).toBe('200-day avg rising. Yes when the average stands above its own value 20 sessions earlier.')
  expect(tip('sma200_rising', null)).toBe('200-day avg rising')        // the filters are still on their way
  expect(tip('vol_up_run')).toBe('Rising-Volume Run')                  // no plain name: the server's
  expect(tip('adr_pct')).toMatch(/^Avg daily range\. Average Daily Range as a percentage of price/)
  expect(tip('price')).toBeUndefined()                                 // the heading says it all
})
