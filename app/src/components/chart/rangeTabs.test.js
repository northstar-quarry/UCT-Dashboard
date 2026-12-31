import { describe, it, expect } from 'vitest'
import {
  RANGE_TABS, rangeSpec, rangeTf, planRange, activeRange, rangeBarCount, rangeCutoffMs, rowMs,
  loadRange, saveRange, RANGE_STORAGE_KEY,
} from './rangeTabs'

// ── fixtures ────────────────────────────────────────────────────────────────
const ET_OPEN_UTC_H = 14   // 09:30 ET in December (EST, UTC-5) = 14:30 UTC
/** 5-minute rows for each ET date given, 09:30 → 15:55 ET (78 rows a day), unix seconds. */
function fiveMinRows(days) {
  const rows = []
  for (const day of days) {
    const start = Date.parse(`${day}T${ET_OPEN_UTC_H}:30:00Z`) / 1000
    for (let i = 0; i < 78; i++) rows.push({ t: start + i * 300 })
  }
  return rows
}
/** Daily rows (weekdays) from `from` to `to`, 'YYYY-MM-DD'. */
function dailyRows(from, to) {
  const rows = []
  for (let ms = Date.parse(`${from}T00:00:00Z`); ms <= Date.parse(`${to}T00:00:00Z`); ms += 86400000) {
    const wd = new Date(ms).getUTCDay()
    if (wd !== 0 && wd !== 6) rows.push({ t: new Date(ms).toISOString().slice(0, 10) })
  }
  return rows
}

describe('the range table', () => {
  it('has the eight ranges, in Robinhood order, each with an interval', () => {
    expect(RANGE_TABS.map((r) => r.label)).toEqual(['1D', '1W', '1M', '3M', 'YTD', '1Y', '5Y', 'All'])
    expect(RANGE_TABS.map((r) => r.tf)).toEqual(['5', '30', '60', 'D', 'D', 'D', 'W', 'M'])
    for (const r of RANGE_TABS) expect(r.name).toBeTruthy()
  })
  it('answers null for an unknown key, never a default range', () => {
    expect(rangeSpec('6M')).toBeNull()
    expect(rangeSpec(null)).toBeNull()
    expect(rangeTf('nope')).toBeNull()
    expect(planRange('nope', 'D')).toBeNull()
  })
})

describe('planRange · reframe on the drawn interval, switch otherwise', () => {
  it('3M, YTD and 1Y on a daily chart reframe the loaded rows (no interval switch)', () => {
    for (const k of ['3M', 'YTD', '1Y']) expect(planRange(k, 'D')).toEqual({ key: k, tf: 'D', switchTf: false })
  })
  it('1D from a daily chart switches to 5m; 5Y to weekly; All to monthly', () => {
    expect(planRange('1D', 'D')).toEqual({ key: '1D', tf: '5', switchTf: true })
    expect(planRange('5Y', 'D')).toEqual({ key: '5Y', tf: 'W', switchTf: true })
    expect(planRange('ALL', 'W')).toEqual({ key: 'ALL', tf: 'M', switchTf: true })
  })
  it('activeRange lights a tab only while the chart is on its interval', () => {
    expect(activeRange('1Y', 'D')).toBe('1Y')
    expect(activeRange('1Y', '60')).toBeNull()   // the member picked 1h from the timeframe sheet
    expect(activeRange('1D', '5')).toBe('1D')
    expect(activeRange(null, 'D')).toBeNull()
  })
})

describe('rangeBarCount · the window in bars of the range interval', () => {
  it('1D = the latest ET session, whatever came before it', () => {
    const rows = fiveMinRows(['2026-12-16', '2026-12-17', '2026-12-18'])
    expect(rangeBarCount('1D', rows)).toBe(78)
  })
  it('1D counts a session in progress (a morning has fewer bars), not a fixed 78', () => {
    const rows = fiveMinRows(['2026-12-17', '2026-12-18']).slice(0, 78 + 12)
    expect(rangeBarCount('1D', rows)).toBe(12)
  })
  it('1W = the latest five sessions', () => {
    const days = ['2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']
    expect(rangeBarCount('1W', fiveMinRows(days))).toBe(5 * 78)
  })
  it('a session window never exceeds the rows there are', () => {
    expect(rangeBarCount('1W', fiveMinRows(['2026-12-18']))).toBe(78)
  })
  it('3M on daily rows = the sessions since the same date three months back', () => {
    const rows = dailyRows('2025-01-02', '2026-12-18')
    const n = rangeBarCount('3M', rows)
    const expected = rows.filter((r) => r.t >= '2026-09-18').length
    expect(n).toBe(expected)
    expect(n).toBeGreaterThan(60)
    expect(n).toBeLessThan(70)
  })
  it('YTD starts at 1 January of the newest bar year', () => {
    const rows = dailyRows('2025-06-02', '2026-01-09')
    expect(rangeBarCount('YTD', rows)).toBe(rows.filter((r) => r.t >= '2026-01-01').length)
    expect(rangeCutoffMs('YTD', rowMs(rows.at(-1)))).toBe(Date.UTC(2026, 0, 1))
  })
  it('(2026-12-29) YTD on the first session of a year: that bar and three before it, never one candle across the chart', () => {
    const rows = dailyRows('2026-06-01', '2027-01-04').filter((r) => r.t !== '2027-01-01')
    expect(rows.at(-1).t).toBe('2027-01-04')
    expect(rangeBarCount('YTD', rows)).toBe(4)
    expect(rangeBarCount('YTD', rows.slice(0, -1)), 'the day before it: the whole old year').toBeGreaterThan(140)
  })
  it('1Y on daily rows is about 252 sessions', () => {
    const n = rangeBarCount('1Y', dailyRows('2020-01-02', '2026-12-18'))
    expect(n).toBeGreaterThan(255)   // weekdays, no holidays in the fixture: 262
    expect(n).toBeLessThan(265)
  })
  it('All is every row', () => {
    const rows = dailyRows('2026-01-02', '2026-03-31')
    expect(rangeBarCount('ALL', rows)).toBe(rows.length)
  })
  it('a window reaching before the first loaded row is counted at the rows spacing (blank space left, history fills it)', () => {
    const rows = dailyRows('2026-10-01', '2026-12-18')   // ~2.5 months loaded, 1Y asked
    const n = rangeBarCount('1Y', rows)
    expect(n).toBeGreaterThan(rows.length)
    expect(n).toBeGreaterThan(240)
    expect(n).toBeLessThan(380)
  })
  it('0 for no rows or an unknown key', () => {
    expect(rangeBarCount('1Y', [])).toBe(0)
    expect(rangeBarCount('nope', dailyRows('2026-01-02', '2026-02-02'))).toBe(0)
  })
  it('reads unix seconds, unix ms, ISO strings and business-day objects alike', () => {
    expect(rowMs({ t: 1766000000 })).toBe(1766000000000)
    expect(rowMs({ t: 1766000000000 })).toBe(1766000000000)
    expect(rowMs({ t: '2026-12-18' })).toBe(Date.UTC(2026, 11, 18))
    expect(rowMs({ time: { year: 2026, month: 12, day: 18 } })).toBe(Date.UTC(2026, 11, 18))
  })
})

describe('the remembered range', () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m } }
  it('round-trips a range and forgets an unknown one', () => {
    const s = mem()
    expect(loadRange(s)).toBeNull()
    saveRange('5Y', s)
    expect(s.m.get(RANGE_STORAGE_KEY)).toBe('5Y')
    expect(loadRange(s)).toBe('5Y')
    s.setItem(RANGE_STORAGE_KEY, '6M')
    expect(loadRange(s)).toBeNull()
    saveRange(null, s)
    expect(s.m.has(RANGE_STORAGE_KEY)).toBe(false)
  })
  it('a storage that throws reads as no range', () => {
    const bad = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
    expect(loadRange(bad)).toBeNull()
    expect(() => saveRange('1Y', bad)).not.toThrow()
  })
})
