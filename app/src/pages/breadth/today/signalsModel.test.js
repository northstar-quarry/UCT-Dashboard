import { describe, it, expect } from 'vitest'
import {
  signalsModel, firingStarts, forwardReturns, rallyDays, pullback, detectorContext, firedSeries, MIN_N,
} from './signalsModel'
import { EVENT_DEFS } from '../views/breadthEvents'

// Synthetic sessions, newest-first. Dates are labels only.
const mk = (n, f) => Array.from({ length: n }, (_, i) => ({ date: `d${String(n - i).padStart(3, '0')}`, ...f(i) }))

describe('firings and what followed', () => {
  it('a run of consecutive firing sessions is ONE firing, dated at its first session', () => {
    // newest-first: [today fired, fired, not, fired, not]
    expect(firingStarts([true, true, false, true, false])).toEqual([1, 3])
    expect(firingStarts([false, null, true])).toEqual([2])
  })

  it('the S&P 500 after a firing: average and share higher per horizon, from stored closes only', () => {
    // S&P rises 1 point a session going forward in time (newest-first: index 0 highest)
    const rows = mk(40, i => ({ sp500_close: 1000 - i }))
    const f = forwardReturns(rows, [30, 25, 10], [5, 20])
    expect(f[0]).toMatchObject({ h: 5, n: 3, higher: 3 })
    expect(f[0].avg).toBeGreaterThan(0)
    expect(f[1]).toMatchObject({ h: 20, n: 2, higher: 2, avg: null })   // n < MIN_N → no average
    expect(MIN_N).toBe(3)
    // a live row's S&P close is carried, never a forward close
    const live = [{ ...rows[0], _live: true }, ...rows.slice(1)]
    expect(forwardReturns(live, [5], [5])[0].n).toBe(0)
  })
})

describe('the follow-through day\'s four conditions', () => {
  it('rally day counts consecutive QQQ up sessions ending today; the pullback is the prior 15 closes', () => {
    const rows = [
      { qqq_day_pct: 1.6, qqq_close: 100 }, { qqq_day_pct: 0.4, qqq_close: 98.4 },
      { qqq_day_pct: 0.2, qqq_close: 98 }, { qqq_day_pct: -2, qqq_close: 97.8 },
      { qqq_day_pct: -1, qqq_close: 99.8 }, { qqq_close: 104 },
    ]
    expect(rallyDays(rows)).toBe(3)
    expect(pullback(rows)).toBeCloseTo((97.8 - 104) / 104 * 100)
    expect(rallyDays([{ qqq_day_pct: -0.1 }])).toBe(0)
  })

  it('reads met / not met per condition', () => {
    const rows = [
      { date: 'd5', qqq_day_pct: 1.6, up_vol_ratio: 1.5, qqq_close: 100 },
      { date: 'd4', qqq_day_pct: 0.5, qqq_close: 98.4 }, { date: 'd3', qqq_day_pct: 0.5, qqq_close: 97.9 },
      { date: 'd2', qqq_day_pct: 0.5, qqq_close: 97.4 }, { date: 'd1', qqq_day_pct: -3, qqq_close: 96.9 },
      { date: 'd0', qqq_close: 104 },
    ].map(r => ({ ...r, is_ftd: false }))   // the collector's own flag: measured, not set
    const ftd = [...signalsModel(rows).building, ...signalsModel(rows).fired].find(e => e.key === 'ftd')
    const steps = Object.fromEntries(ftd.prox.steps.map(s => [s.key, s.met]))
    expect(steps).toEqual({ rally: true, qqq: true, vol: true, pullback: true })
    expect(ftd.prox.pct).toBe(1)
  })
})

describe('signalsModel', () => {
  it('fired today leads; the reading names the line it crossed; detectors are the ledger\'s', () => {
    const rows = mk(30, i => ({ mcclellan_osc: i === 0 ? -137 : 10, is_ftd: false }))
    const m = signalsModel(rows)
    const cold = m.fired.find(e => e.key === 'mcclellanCold')
    expect(cold).toBeTruthy()
    expect(cold.prox.reading).toBe('McClellan −137.0')
    expect(cold.prox.line).toBe('fires at −80 or lower')
    expect(cold.definition).toMatch(/−80/)
    // same verdict as the Event Ledger's own detector
    const ctx = detectorContext(rows)
    expect(firedSeries(EVENT_DEFS.find(d => d.key === 'mcclellanCold'), ctx)[0]).toBe(true)
  })

  it('the rest sort by how close they are to firing, with a proximity on the published line', () => {
    const rows = mk(30, i => ({ mcclellan_osc: i === 0 ? 60 : 0, hvc_52w: i === 0 ? 20 : 5, is_ftd: false }))
    const m = signalsModel(rows)
    const hot = m.building.find(e => e.key === 'mcclellanHot')
    expect(hot.prox.pct).toBeCloseTo(0.75)
    expect(m.building.find(e => e.key === 'hvcSurge').prox.pct).toBeCloseTo(0.2)
    const order = m.building.map(e => e.key)
    expect(order.indexOf('mcclellanHot')).toBeLessThan(order.indexOf('hvcSurge'))
  })

  it('history: past firings carry their dates and the S&P move after them', () => {
    const rows = mk(40, i => ({ mcclellan_osc: i === 25 || i === 12 ? 120 : 0, sp500_close: 1000 - i, is_ftd: false }))
    const hot = signalsModel(rows).building.find(e => e.key === 'mcclellanHot')
    expect(hot.history.map(h => h.i)).toEqual([12, 25])
    expect(hot.lastDate).toBe(rows[12].date)
    expect(hot.sessionsAgo).toBe(12)
    expect(hot.history[0].ret5).toBeCloseTo(5 / 988)
    expect(hot.forward[0]).toMatchObject({ n: 2, avg: null })
  })

  it('a signal with no data in the window is listed as not measurable, not as quiet', () => {
    const m = signalsModel(mk(5, () => ({ mcclellan_osc: 0 })))
    expect(m.unavailable.map(e => e.key)).toEqual(expect.arrayContaining(['zweig', 'vol90up', 'ftd', 'lowWashout']))
    expect(signalsModel([])).toMatchObject({ fired: [], building: [], sessions: 0 })
  })

  it('Zweig: armed after a dip below 40%, with the day count; otherwise it needs the dip first', () => {
    // 20 sessions at a 30% advancing share, then 3 strong ones — the EMA dipped and is climbing.
    const asc = [...Array(20).fill(0.3), 0.8, 0.85, 0.9]
    const rows = asc.map((r, k) => ({ date: `d${k}`, advancing: r * 1000, declining: (1 - r) * 1000 })).reverse()
    const z = [...signalsModel(rows).building, ...signalsModel(rows).fired].find(e => e.key === 'zweig')
    expect(z.prox.armed).toBe(true)
    expect(z.prox.day).toBeGreaterThanOrEqual(1)
    expect(z.prox.pct).toBeGreaterThan(0)
    const flat = Array(25).fill(0.55).map((r, k) => ({ date: `d${k}`, advancing: r * 1000, declining: (1 - r) * 1000 })).reverse()
    const zf = signalsModel(flat).building.find(e => e.key === 'zweig')
    expect(zf.prox).toMatchObject({ armed: false, pct: 0, line: 'needs a dip below 40% first' })
  })
})
