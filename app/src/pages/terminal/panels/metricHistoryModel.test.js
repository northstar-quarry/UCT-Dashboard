// METR's pure half: the choice, the question, and what is drawn from the answer.
import { describe, expect, it } from 'vitest'
import { dayAt, drawnRange, historyUrl, metrFailure, metrView, normChoice, peerInput, readCatalog, shareOf, valueText } from './metricHistoryModel'

const DATES = ['2030-01-02', '2030-01-03', '2030-01-04', '2030-01-07']
const BODY = (over = {}) => ({ column: 'pe_ttm', span: '1Y', weekly: false, dates: DATES, begins: '2006-01-03', group: null,
  series: [{ symbol: 'ZZA', values: [20, null, 24, 22] }, { symbol: 'ZZB', values: [null, null, null, null] }], ...over })

describe('the choice', () => {
  it('fills in the defaults, reads a word or a column, and drops the stock itself and a repeat', () => {
    expect(normChoice({}, 'ZZA')).toEqual({ metric: 'rs_rank', span: '5Y', group: null, peers: [] })
    expect(normChoice({ metric: 'PE', span: '10Y', group: 'sector', peers: ['zzb', 'ZZA', 'ZZB', '$BRK/B'] }, 'ZZA'))
      .toEqual({ metric: 'pe_ttm', span: '10Y', group: 'sector', peers: ['ZZB', 'BRK-B'] })
    expect(normChoice({ metric: 'NOPE', span: '3D', group: 'planet', peers: 'ZZB' }, 'ZZA')).toEqual(normChoice({}, 'ZZA'))
  })
  it('asks one question', () => {
    expect(historyUrl('ZZA', normChoice({ metric: 'PE', group: 'industry', peers: ['ZZB'] }, 'ZZA')))
      .toBe('/api/screener/history/pe_ttm?symbols=ZZA%2CZZB&span=5Y&group=industry')
  })
  it('says why a typed ticker is not added', () => {
    const at = { sym: 'ZZA', peers: ['ZZB'] }
    expect(peerInput(' zzc ', at)).toEqual({ sym: 'ZZC' })
    for (const bad of ['', '12', 'ZZA', 'ZZB']) expect(peerInput(bad, at).error, bad).toBeTruthy()
    expect(peerInput('ZZG', { sym: 'ZZA', peers: ['ZZB', 'ZZC', 'ZZD', 'ZZE'] }).error).toMatch(/Up to 4/)
  })
})

it('the picker offers only what the server holds', () => {
  const c = readCatalog({ columns: [{ key: 'pe_ttm', begins: '2006-01-03' }, { key: 'rs_rank', begins: '2006-01-03' }, { key: 'unknown_thing', begins: null }] })
  expect(c.groups.map((g) => [g.group, g.metrics.map((m) => m.key)])).toEqual([['Strength and trend', ['rs_rank']], ['Valuation', ['pe_ttm']]])
  expect(c.count).toBe(2)
  expect(readCatalog({})).toBeNull()
})

describe('what is drawn', () => {
  it('a missing value breaks the line and is never 0', () => {
    const v = metrView(BODY(), { key: 'pe_ttm' })
    expect(v.chart.series[0].path.match(/M/g)).toHaveLength(2)
    expect(v.chart.min).toBe(20)
    expect(v.rows[0]).toMatchObject({ first: { text: '20.0', day: 'Jan 2, 2030' }, last: { text: '22.0', day: 'Jan 7, 2030' }, high: { text: '24.0' }, low: { text: '20.0' } })
    expect(v.rows[1]).toMatchObject({ first: null, last: null, count: 0 })
    expect(v.silent).toEqual(['ZZB'])
    expect(v.newest).toBe('2030-01-07')
  })
  it('the group is one more line; one with no median is not', () => {
    const g = { kind: 'industry', name: 'Semiconductors', companies: 40, values: [30, 31, 32, 33] }
    expect(metrView(BODY({ group: g }), { key: 'pe_ttm' }).rows[2]).toMatchObject({ key: 'group', symbol: null, name: 'Semiconductors median' })
    expect(metrView(BODY({ group: { ...g, values: null } }), { key: 'pe_ttm' }).rows).toHaveLength(2)
  })
  it('refuses another metric\'s answer and a line that does not fit the dates', () => {
    expect(metrView(BODY(), { key: 'rs_rank' })).toBeNull()
    expect(metrView(BODY({ series: [{ symbol: 'ZZA', values: [1, 2] }] }), { key: 'pe_ttm' })).toBeNull()
    expect(metrView(null, { key: 'pe_ttm' })).toBeNull()
  })
  it('a zero line only when the values cross zero', () => {
    const of = (values) => metrView(BODY({ column: 'chg_pct_1m', series: [{ symbol: 'ZZA', values }] }), { key: 'chg_pct_1m' }).zero
    expect(of([-5, 5, 2, 1])).toBeCloseTo(100)
    expect(of([5, 6, 2, 1])).toBeNull()
  })
  it('a P/E spike is cut at the edge of the picture and keeps its real value in the table', () => {
    const dates = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10))
    const values = dates.map((_, i) => (i === 30 ? 4000 : 20 + (i % 5)))
    const v = metrView({ ...BODY({ dates }), series: [{ symbol: 'ZZA', values }] }, { key: 'pe_ttm' })
    expect(v.range).toBeTruthy()
    expect(v.chart.max).toBeLessThan(60)
    expect(v.rows[0].high.text).toBe('4000.0')
    expect(drawnRange('pe_ttm', values.filter((x) => x < 100))).toBeNull()
    expect(drawnRange('rs_rank', values)).toBeNull()
  })
  it('the pointer finds the nearest day, and the day finds its place', () => {
    const v = metrView(BODY(), { key: 'pe_ttm' })
    expect([0, 0.45, 1, 9, -1].map((s) => dayAt(v, s))).toEqual([0, 2, 3, 3, 0])
    expect(shareOf(v, 3)).toBe(1)
  })
})

it('a value is written as the Screener writes it, and a grade as its letter', () => {
  expect(valueText('pe_ttm', 31.25)).toMatch(/^31\.[23]$/)
  expect(valueText('market_cap', 3.2e12)).toMatch(/^\$3\.2\d*T$/)
  expect([1, 3, 5].map((v) => valueText('accdis', v))).toEqual(['E', 'C', 'A'])
  expect(valueText('rs_rank', null)).toBe('no value')
})

it('a failure says which kind it is', () => {
  expect(metrFailure({ status: 402 })).toMatchObject({ state: 'locked', retry: false })
  expect(metrFailure({ status: 404 })).toMatchObject({ state: 'off', retry: false })
  expect(metrFailure({ status: 503 })).toMatchObject({ state: 'error', retry: true })
})
