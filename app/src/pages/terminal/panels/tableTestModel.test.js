import { describe, expect, it } from 'vitest'
import { headline, pct, points, readTest, signOf, testSpecOf } from './tableTestModel'

const H = (over = {}) => ({ n: 80, few: false, up: 61.2, avg: 2.44, median: 1.1, best: 9, worst: -7, base: 1.2, edge: 1.24, beat: 55, ...over })
export const ANSWER = (over = {}) => ({
  weeks: 1090, first: '2006-01-06', last: '2030-01-04', horizons: [5, 21, 63], floor: 30, notes: ['A record of what happened, not a forecast.'],
  signals: 1234, stocks: 410, now: 7, all: [H({ avg: 0.6, edge: 0.02 }), H(), { n: 12, few: true }],
  years: [{ year: 2029, signals: 60, h: [H(), H({ edge: -0.8, avg: -1 }), { n: 3, few: true }] }], phases: [{ phase: 'correction', signals: 90, h: [H(), H(), H()] }],
  recent: [{ symbol: 'ZZA', day: '2030-01-04', h: [null, null, null] }, { symbol: 'ZZB', day: '2029-12-28', h: [-3.4, null, null] }], ...over,
})

it('a test depends on the rules and nothing else', () => {
  const t = { filters: [{ key: 'rs_rank', op: 'gte', min: 80 }], sort: { key: 'price' }, columns: ['ticker'], indicators: ['ind:x'], rest: { logic: { op: 'and', rules: [] }, view: 'v' } }
  expect(testSpecOf(t)).toEqual({ filters: t.filters, logic: t.rest.logic })
})

describe('the headline', () => {
  const t = readTest(ANSWER())
  it('says how many, how much, and against what', () => {
    expect(headline(t, 1)).toBe('Since Jan 6, 2006, 410 stocks joined this table 1,234 times. 1 month later they were up 2.4% on average, 1.2 points better than the average stock on the same day. 61% of them rose.')
    expect(headline(t, 0)).toContain('about the same as the average stock')
  })
  it('too few is said as that, never as a rate', () => {
    expect(headline(t, 2)).toContain('Too few of them have a result after 3 months')
    expect(headline(t, 2)).not.toContain('%')
  })
  it('nobody joined', () => {
    expect(headline(readTest(ANSWER({ signals: 0, stocks: 0 })), 1)).toBe('No stock joined this table in the 1,090 weeks checked since Jan 6, 2006.')
  })
})

it('an answer in another shape is refused, and a row that does not fit the horizons is left out', () => {
  expect(readTest(null)).toBeNull()
  expect(readTest({ signals: 3 })).toBeNull()
  expect(readTest(ANSWER({ years: [{ year: 2029, signals: 1, h: [H()] }] })).years).toEqual([])
  expect(readTest(ANSWER()).phases[0].label).toBe('In a correction')
})

it('a missing number is a dash, and a change that rounds to nothing has no color', () => {
  expect([pct(null), points(undefined), pct(1.25), points(-0.8)]).toEqual(['—', '—', '+1.3%', '-0.8 pts'])
  expect([points(-0.04), points(0.03), pct(-0.01), pct(0)]).toEqual(['0.0 pts', '0.0 pts', '0.0%', '0.0%'])
  expect([signOf(0.01), signOf(1), signOf(-1), signOf(null)]).toEqual([null, 'up', 'down', null])
})
