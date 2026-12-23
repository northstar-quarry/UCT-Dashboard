// A plan as the Create panel shows it: a line for each part, and the screen without the parts taken out.
import { describe, expect, test } from 'vitest'
import { listOptions, openScreen, planParts, planSpec } from '../createPlan'

const meta = { filters: [
  { key: 'rs_rank', label: 'RS Rank', type: 'range', column: 'rs_rank', presets: [{ label: 'Any' }] },
  { key: 'market_cap', label: 'Market Cap', type: 'range', column: 'market_cap', presets: [] },
  { key: 'sector', label: 'Sector', type: 'enum', column: 'sector', presets: [{ label: 'Technology', value: 'Technology', op: 'eq' }] }] }
const LOGIC = { all: [{ key: 'price', op: 'gt', min: 5 }, { any: [{ key: 'rs_rank', op: 'gte', min: 90 }, { key: 'price', op: 'lt', max: 9 }] }] }
const plan = {
  kind: 'screen', name: 'Mine', columns: ['short_ratio', 'gone'], lists: ['Swing Ideas'],
  rules: [{ text: 'NOT: Price is above 5', sub: [] }, { text: 'Any of the following:', sub: ['RS Rank is at least 90', 'Price is below 9'] }],
  spec: {
    filters: [{ key: 'sector', op: 'in', values: ['Technology'] }, { key: 'list', op: 'in', value: 'wl:7' }, { key: 'universe', op: 'eq', value: 'uct' },
      { key: 'tickers', op: 'in', values: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] }, { key: 'scan', op: 'in', value: 'abc' }],
    logic: LOGIC, sort: { key: 'market_cap', dir: 'asc' }, rank: null } }

test('every part of the plan is one line in words', () => {
  expect(planParts(plan, meta).map(p => p.text)).toEqual(['Sector: Technology', 'On your list Swing Ideas', 'Liquid stocks only (the UCT Universe)',
    'Only A, B, C, D, E, F, G and 3 more', 'Passes your scan', 'Not: Price is above 5', 'Any of the following:', 'Ordered by Market Cap, lowest first'])
  expect(planParts(plan, meta)[6].sub).toHaveLength(2)
})
test('a ranking says how many and by what, and stands for the order', () => {
  const spec = { filters: [], sort: { key: 'price', dir: 'desc' }, rank: { criteria: [{ key: 'market_cap' }, { key: 'sector' }], top_n: 20 } }
  expect(planParts({ spec }, meta).map(p => p.text)).toEqual(['The top 20 by Market Cap and Sector'])
  expect(planParts({ spec: { ...spec, rank: { criteria: [{ key: 'market_cap' }] } } }, meta)[0].text).toBe('Ranked by Market Cap')
})

describe('taking a part out', () => {
  const ids = Object.fromEntries(planParts(plan, meta).map(p => [p.text, p.id]))
  test('takes out that part only', () => {
    const left = planSpec(plan, new Set([ids['Sector: Technology'], ids['Not: Price is above 5']]))
    expect(left.filters.map(f => f.key)).toEqual(['list', 'universe', 'tickers', 'scan'])
    expect(left.logic).toEqual({ all: [LOGIC.all[1]] })
    expect(left.sort).toEqual({ key: 'market_cap', dir: 'asc' })
    expect(planSpec(plan)).toEqual({ filters: plan.spec.filters, logic: LOGIC, sort: plan.spec.sort })
  })
  test('all of them leaves no screen', () => {
    expect(planSpec(plan, new Set(planParts(plan, meta).map(p => p.id)))).toBeNull()
  })
  test('a group that is the whole logic goes as one', () => {
    const one = { spec: { filters: [{ key: 'price', op: 'gt', min: 1 }], logic: LOGIC.all[1] }, rules: [plan.rules[1]] }
    expect(planSpec(one).logic).toEqual(LOGIC.all[1])
    expect(planSpec(one, new Set(['l0']))).toEqual({ filters: one.spec.filters })
  })
})

test('a plan becomes a widget: its columns only when a table was asked for', () => {
  const spec = { filters: [] }
  expect(listOptions(plan, spec, 'Mine', false)).toEqual({ spec, screen: { id: 'made-Mine', name: 'Mine', kind: 'made', spec } })
  const table = listOptions(plan, spec, 'Mine', true)
  expect([table.rows, table.cols, table.spec.columns]).toEqual(['table', ['short_ratio'], ['short_ratio']])
})
test('the open screen as the server reads it', () => {
  expect(openScreen('X', { filters: [{ key: 'price' }] }, ['price', 'gone'])).toEqual({ name: 'X', filters: [{ key: 'price' }], logic: null, sort: null, rank: null, columns: ['price'] })
  expect(openScreen('X', null)).toBeNull()
})
