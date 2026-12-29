import { expect, test } from 'vitest'
import { factColumns, factWords, rowFact } from '../rowFact'

test('a screen is about its buy point first, then earnings, then sales, or about none of them', () => {
  const on = (...keys) => rowFact(Object.fromEntries(keys.map(k => [k, { op: 'gte', min: 1 }])))
  expect(on('eps_yoy_last', 'sales_yoy_last', 'base_pivot_dist_pct')).toBe('buy')
  expect(on('sales_yoy_last', 'eps_yoy_low_3')).toBe('eps')
  expect(on('turned_profit_last')).toBe('sales')
  expect(on('rs_rank')).toBeNull()
  expect(rowFact({ eps_yoy_last: null })).toBeNull() // a filter that is off
  expect(factColumns('eps')).toEqual(['eps_yoy_last'])
  expect(factColumns('buy')).toEqual([])
  expect(on('weekly_vol_ratio', 'pct_vs_10wk')).toBe('line')
  expect(on('pct_vs_10wk', 'sales_yoy_last')).toBe('sales')
  expect(on('weekly_vol_ratio', 'weeks_up')).toBe('week')
  expect(on('pct_vs_40wk')).toBeNull()
  expect(factColumns('line')).toEqual(['pct_vs_10wk'])
  expect(factColumns('week')).toEqual(['weekly_vol_ratio'])
  expect(on('pct_vs_ema20', 'rs_rank')).toBe('avg20')
  expect(factColumns('avg20')).toEqual(['pct_vs_ema20'])
  expect(on('eps_yoy_last', 'on_lists')).toBe('lists')
  expect(on('on_lists', 'base_pivot_dist_pct')).toBe('buy')
  expect(factColumns('lists')).toEqual(['on_lists'])
  expect([factWords('lists', { on_lists: 7 }), factWords('lists', { on_lists: 1 }), factWords('lists', {})]).toEqual(['7 lists', '1 list', null])
  expect(factColumns(null)).toEqual([])
})
test('a screen for one pattern leads with the buy point when that pattern has one', () => {
  const meta = [{ key: 'base_structure', presets: [{ label: 'Any' }, { label: 'Flat Base', op: 'contains', value: ',flat-base,', pivot: true }, { label: 'EMA Crossback', op: 'contains', value: ',ema-crossback,' }] }]
  const has = (value, more = {}) => ({ base_structure: { op: 'contains', value }, ...more })
  expect(rowFact(has(',flat-base,'), meta)).toBe('buy')
  expect(rowFact(has(',flat-base,', { eps_yoy_last: { op: 'gte', min: 25 } }), meta)).toBe('buy')
  // no buy point of its own, a pattern the server does not list, or a server that marks none: the setup's words, as before
  expect(rowFact(has(',ema-crossback,'), meta)).toBe('avg20') // a pullback to an average: how far from it
  expect(rowFact(has(',pocket-pivot,'), meta)).toBeNull()
  expect(rowFact(has(',gone,'), meta)).toBeNull()
  expect(rowFact(has(',flat-base,'))).toBeNull()
  expect(rowFact({ rs_rank: { op: 'gte', min: 90 } }, meta)).toBeNull()
})
test('the 10-week line is said as a distance and a week as its volume, and a blank says nothing', () => {
  expect(factWords('line', { pct_vs_10wk: 0.88 })).toBe('0.9% above')
  expect(factWords('line', { pct_vs_10wk: -1.24 })).toBe('1.2% below')
  expect(factWords('line', { pct_vs_10wk: -0.04 })).toBe('At the line')
  expect(factWords('line', { pct_vs_10wk: null })).toBeNull()
  expect(factWords('avg20', { pct_vs_ema20: 0.42, pct_vs_10wk: 9 })).toBe('0.4% above')
  expect(factWords('avg20', { pct_vs_ema20: -0.01 })).toBe('At the avg')
  expect(factWords('week', { weekly_vol_ratio: 2.01 })).toBe('2.0× avg')
  expect(factWords('week', { weekly_vol_ratio: null })).toBeNull()
})
test('growth is a whole percent with its sign, capped where it stops meaning anything, and never a guess', () => {
  expect(factWords('eps', { eps_yoy_last: 59.6 })).toBe('EPS +60%')
  expect(factWords('eps', { eps_yoy_last: -12.2 })).toBe('EPS −12%')
  expect(factWords('eps', { eps_yoy_last: 0.2 })).toBe('EPS 0%')
  expect(factWords('eps', { eps_yoy_last: 4200 })).toBe('EPS >999%')
  expect(factWords('sales', { sales_yoy_last: 25 })).toBe('Sales +25%')
  expect(factWords('eps', { eps_yoy_last: null, sales_yoy_last: 25 })).toBeNull()
  expect(factWords(null, { eps_yoy_last: 5 })).toBeNull()
})
