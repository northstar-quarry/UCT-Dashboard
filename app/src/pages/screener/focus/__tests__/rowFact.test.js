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
