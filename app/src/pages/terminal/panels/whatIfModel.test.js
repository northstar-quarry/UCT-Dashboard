import { expect, it } from 'vitest'
import { WHAT_IF_MAX, holdings, pastDeclines, scenario, whatIfUrl } from './whatIfModel'

const POS = [
  { symbol: 'ZZA', shares: 10, side: 'Long' }, { symbol: 'ZZA', shares: 5, side: 'Long' }, { symbol: 'ZZB', shares: 20, side: 'Short' },
  { symbol: 'ZZC', shares: 1, side: 'Long' }, { symbol: 'ZZD', shares: 9, side: 'Long', closedAt: 1 }, { symbol: 'ZZE', shares: 2, isOption: true },
]
const PRICE = { ZZA: 100, ZZB: 50 }
const BODY = {
  declines: [{ from: '2030-01-02', to: '2030-02-01', pct: -20, ongoing: false }, { from: '2020-01-02', to: '2020-02-01', pct: -30, ongoing: false }],
  symbols: { ZZA: { state: 'ok', beta: 1.5, fit: 0.4, moves: [-40, null] }, ZZB: { state: 'ok', beta: 1, fit: 0.2, moves: [-10, null] } },
}
const held = () => holdings(POS, (p) => PRICE[p.symbol])

it('one row a stock, a short below zero, closed and option rows out, an unpriced one named', () => {
  expect(held()).toEqual({ rows: [{ sym: 'ZZA', value: 1500 }, { sym: 'ZZB', value: -1000 }], unpriced: ['ZZC'] })
})

it('a market move is each stock by its own sensitivity; a short gains', () => {
  const got = scenario(held().rows, BODY, -10)
  expect(got.rows.map((r) => r.change)).toEqual([-225, 100])
  expect([got.change, got.worth, got.left]).toEqual([-125, 2500, []])
  expect(scenario([{ sym: 'ZZA', value: 100 }], { symbols: { ZZA: { state: 'ok', beta: 9 } } }, -20).change).toBe(-100)
  expect(scenario([{ sym: 'NEW', value: 100 }], { symbols: { NEW: { state: 'ok', beta: null } } }, -10)).toMatchObject({ change: 0, worth: 0, left: ['NEW'] })
})

it('a past drop counts what traded then and says how much of the money that is', () => {
  const [a, b] = pastDeclines([...held().rows, { sym: 'NEW', value: 2500 }], BODY)
  expect(a).toMatchObject({ change: -500, pct: -20, counted: 2, share: 0.5, worst: { sym: 'ZZA', move: -40 } })
  expect(b).toMatchObject({ change: null, pct: null, counted: 0 })
})

it('asks for symbols only, bounded and in one order', () => {
  expect(whatIfUrl(held().rows)).toBe('/api/research/what-if?symbols=ZZA,ZZB')
  expect(whatIfUrl([])).toBeNull()
  expect(whatIfUrl(Array.from({ length: 60 }, (_, i) => ({ sym: `S${i}` }))).split(',').length).toBe(WHAT_IF_MAX)
})
