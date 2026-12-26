import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// CAP's pure half: the URLs, the failures (the switched-off 404 told from "not held"), the line breaking at a gap
// (never 0), the gap reasons in words, the structure, and the headline from /latest.
import { describe, it, expect } from 'vitest'
import {
  CAP_STATUS_URL, capCommandArgs, capFailure, capLatestUrl, capLine, capRead, capSeries, capSeriesUrl, gapSummary, gapWords, normCapSpan,
} from './capModel'

const CAP_BODY = (over = {}) => ({
  ticker: 'QQZA', issuer_id: 'cik:1', listing: { start: '2020-01-02', end: null }, company_level: true, build_id: 'b1',
  points: [['2031-01-02', 1.0e12], ['2031-01-03', 1.1e12], ['2031-01-09', 1.2e12], ['2031-01-10', 1.25e12]],
  gaps: [{ start: '2031-01-06', end: '2031-01-08', reason: 'CORPORATE_ACTION_HOLD', n_days: 3 }],
  structure: [{ start: '2020-01-02', end: '2031-01-10', classes: ['COMMON'], kind: 'SINGLE', reason: null, components: [['COMMON', 'QQZA', 1, 'listed']] }],
  authority: {}, currentness: { state: 'CURRENT', latest_valued_session: '2031-01-10', lag_sessions: 0 },
  ...over,
})
const CAP_LATEST = { ticker: 'QQZA', date: '2031-01-10', company_market_cap: 1.25e12, security_market_cap: 1.25e12 }

describe('CAP urls and words', () => {
  it('the three reads; the span reads from that many years back, HISTORY from the start', () => {
    expect(CAP_STATUS_URL).toBe('/api/marketcap/pit-status')
    expect(capSeriesUrl('qqza', '5Y', '2031-01-10')).toBe('/api/marketcap/pit/QQZA?start=2026-01-10')
    expect(capSeriesUrl('QQZA', 'HISTORY', '2031-01-10')).toBe('/api/marketcap/pit/QQZA')
    expect(capSeriesUrl('', '5Y', '2031-01-10')).toBeNull()
    expect(capLatestUrl('QQZA')).toBe('/api/marketcap/pit/QQZA/latest')
    expect(normCapSpan('nope')).toBe('5Y')
    expect(capCommandArgs({ span: '5Y' })).toEqual([])
    expect(capCommandArgs({ span: '10Y' })).toEqual(['10Y'])
  })

  it('a 404 on the status read is the switched-off server; on the series it is "not held"; 503 retries', () => {
    expect(capFailure({ status: 404 }, { which: 'status' })).toMatchObject({ state: 'off', kind: 'locked', retry: false })
    expect(capFailure({ status: 404 })).toMatchObject({ state: 'not_held', retry: false })
    expect(capFailure({ status: 403 })).toMatchObject({ state: 'plan', kind: 'locked' })
    expect(capFailure({ status: 401 })).toMatchObject({ state: 'signed_out', retry: true })
    expect(capFailure({ status: 503 })).toMatchObject({ state: 'unavailable', retry: true })
    expect(capFailure({ timedOut: true })).toMatchObject({ state: 'timeout' })
  })

  it('a reason code reads in words, and an unknown one is said as its code', () => {
    expect(gapWords('NO_VALID_PRICE')).toBe('no usable closing price that day')
    expect(gapWords('SOMETHING_NEW')).toContain('SOMETHING_NEW')
  })
})

describe('CAP reads the answer', () => {
  it('a zero, a negative or a malformed point is dropped, never drawn', () => {
    const s = capSeries(CAP_BODY({ points: [['2031-01-02', 0], ['2031-01-03', -1], ['x', 5], ['2031-01-04', 7e9]] }))
    expect(s.points).toEqual([{ d: '2031-01-04', v: 7e9 }])
    expect(capSeries({ nope: 1 })).toBeNull()
  })

  it('a gap run between two valued days lifts the pen', () => {
    const s = capSeries(CAP_BODY())
    const line = capLine(s.points, s.gaps)
    expect(line.map((p) => p.v)).toEqual([1.0e12, 1.1e12, null, 1.2e12, 1.25e12])
    const view = capRead({ series: CAP_BODY(), latest: CAP_LATEST, span: '5Y' })
    expect(view.chart.series[0].path.match(/M/g)).toHaveLength(2)
  })

  it('the headline from /latest, the change over the span, the gaps grouped, the structure newest first', () => {
    const v = capRead({ series: CAP_BODY(), latest: CAP_LATEST, span: '5Y' })
    expect(v.state).toBe('ok')
    expect(v.head).toMatchObject({ value: 1.25e12, date: '2031-01-10' })
    expect(v.change.text).toBe('+25.0%')
    expect(v.gaps).toEqual([{ reason: 'CORPORATE_ACTION_HOLD', words: gapWords('CORPORATE_ACTION_HOLD'), runs: 1, days: 3, newest: '2031-01-08' }])
    expect(v.structure[0]).toMatchObject({ kind: 'SINGLE', words: 'one listed share class', tickers: ['QQZA'] })
    expect(v.currentness.words).toBeNull()
    expect(v.words).toContain('$1.25T')
  })

  it('every day a gap is "no value", with the reasons; a stale build says so', () => {
    const v = capRead({ series: CAP_BODY({ points: [], currentness: { state: 'STALE' } }), latest: { date: null, company_market_cap: null, reason: 'MULTI_CLASS_UNRESOLVED' } })
    expect(v.state).toBe('no_value')
    expect(v.headReason).toBe(gapWords('MULTI_CLASS_UNRESOLVED'))
    expect(v.currentness.words).toMatch(/behind/)
    expect(capRead({ series: { points: 'x' } }).state).toBe('bad_shape')
  })

  it('gaps are summed per reason, the longest first', () => {
    const g = gapSummary([
      { start: '2031-01-01', end: '2031-01-02', reason: 'A', days: 2 },
      { start: '2031-02-01', end: '2031-02-09', reason: 'B', days: 7 },
      { start: '2031-03-01', end: '2031-03-02', reason: 'A', days: 2 },
    ])
    expect(g.map((x) => [x.reason, x.runs, x.days])).toEqual([['B', 1, 7], ['A', 2, 4]])
  })
})

// 2026-12-25: `PTIV CAP` read "held back (REGISTERED_ISSUANCE_EXCEEDS_SHARE_STATE)". The server's own list is the list.
describe('every reason the build can give has plain words', () => {
  const py = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../api/services/marketcap/reasons.py'), 'utf8')
  const value = Object.fromEntries([...py.matchAll(/^([A-Z_]+) = "([A-Z_]+)"/gm)].map((m) => [m[1], m[2]]))
  const codes = py.match(/REASON_CODES = \(([^)]*)\)/)[1].split(',').map((n) => n.trim()).filter(Boolean).map((n) => value[n])
  it('reads the server list', () => {
    expect(codes.length).toBeGreaterThan(25)
    expect(codes.every(Boolean)).toBe(true)
  })
  it.each(codes)('%s', (code) => {
    expect(gapWords(code)).not.toMatch(/[A-Z]{3,}_|^held back \(/)
  })
})
