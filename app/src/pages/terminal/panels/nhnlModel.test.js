// NHNL's pure half: the weekdays it walks, the walk itself (a failed read is never "no samples"), the counts and
// their peaks, lows missing from the answer said, and the failures.
import { describe, it, expect } from 'vitest'
import { candidateDays, etClock, hasCounts, nhnlFailure, nhnlRead, nhnlUrl, walkDays } from './nhnlModel'

const T0 = Date.UTC(2031, 2, 3, 14, 31) / 1000          // 9:31 AM ET (EST)
const PATH = (over = {}) => ({ ok: true, date: '2031-03-03', path: {
  new_52w_highs: [[T0, 40], [T0 + 600, 62], [T0 + 1200, 55]],
  new_52w_lows: [[T0, 12], [T0 + 600, 9], [T0 + 1200, 14]],
}, open: {}, ...over })

describe('NHNL days', () => {
  it('today and the weekdays before it, newest first', () => {
    expect(candidateDays('2031-03-03')).toEqual(['2031-03-03', '2031-02-28', '2031-02-27', '2031-02-26', '2031-02-25'])  // a Monday
    expect(candidateDays('2031-03-02', 2)).toEqual(['2031-02-28', '2031-02-27'])                                          // a Sunday
    expect(candidateDays('nope')).toEqual([])
    expect(nhnlUrl('2031-03-03')).toBe('/api/breadth-monitor/session-path/2031-03-03')
    expect(nhnlUrl('x')).toBeNull()
  })

  it('the walk: the first day with counts wins; a failed read stops it; every day empty is "none"', () => {
    const empty = { body: { ok: false, date: 'x', path: {}, open: {} } }
    const found = { body: PATH() }
    expect(walkDays([found])).toMatchObject({ state: 'found', at: 0 })
    expect(walkDays([empty, found])).toMatchObject({ state: 'found', at: 1 })
    expect(walkDays([empty, { loading: true }])).toMatchObject({ state: 'loading', at: 1 })
    expect(walkDays([empty, { error: { status: 500 } }])).toMatchObject({ state: 'failed', at: 1 })
    expect(walkDays([{ body: { nope: 1 } }])).toMatchObject({ state: 'failed', error: null })
    expect(walkDays([empty, empty])).toEqual({ state: 'none' })
    expect(hasCounts(PATH({ ok: false }))).toBe(false)
  })
})

describe('NHNL counts', () => {
  it('now, the first sample and the peak of each; highs minus lows', () => {
    const v = nhnlRead(PATH(), { today: '2031-03-03' })
    expect(v.highs).toMatchObject({ now: 55, open: 40, peak: 62 })
    expect(v.lows).toMatchObject({ now: 14, open: 12, peak: 14 })
    expect(v.netText).toBe('+41')
    expect(v.today).toBe(true)
    expect(v.chart.series.map((s) => s.key)).toEqual(['highs', 'lows'])
    expect(v.chart.min).toBe(0)
    expect(etClock(T0)).toBe('9:31 AM')
    expect(v.fromText).toBe('9:31 AM ET')
    expect(v.words).toContain('New highs 55')
  })

  it('lows missing from the answer are said, never drawn flat; no net without both', () => {
    const v = nhnlRead(PATH({ path: { new_52w_highs: [[T0, 40], [T0 + 60, 41]] } }), { today: '2031-03-04' })
    expect(v.lowsMissing).toBe(true)
    expect(v.lows).toBeNull()
    expect(v.net).toBeNull()
    expect(v.today).toBe(false)
    expect(v.chart.series[1].path).toBe('')
    expect(nhnlRead({ ok: true }).state).toBe('bad_shape')
  })

  it('failures in words', () => {
    expect(nhnlFailure({ status: 402 })).toMatchObject({ state: 'plan', kind: 'locked', retry: false })
    expect(nhnlFailure({ status: 401 })).toMatchObject({ state: 'signed_out', retry: true })
    expect(nhnlFailure({ timedOut: true })).toMatchObject({ state: 'timeout' })
  })
})
