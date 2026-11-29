// F7 (2026-11-29): inExtendedSession answers from one ET day's window; the same answer, for every second, as the
// per-hour read it fronts (the formula below, verbatim from that read). Swept over 2000-2030 by the hour, both 2026 DST
// days by the minute, every half day and holiday of 2024-2027 by the minute, fractional seconds, and in and out of order.
import { describe, it, expect } from 'vitest'
import { inExtendedSession, clampToExtendedSession } from './extendedSession'
import { etDateOf, etMinuteOfDay } from '../../components/chart/barTime'
import { closeTime, EARLY_CLOSE_ROWS, HOLIDAY_ROWS } from '../../lib/marketClock/sessionCalendar'

function oracle(sec) {
  const h = Math.floor(Number(sec) / 3600)
  if (!Number.isFinite(h)) return true
  const start = h * 3600
  const close = closeTime(etDateOf(start))
  return close !== null && etMinuteOfDay(start) >= 240 && start < close.getTime() / 1000 + 4 * 3600
}
const utc = (y, m, d, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h, mi) / 1000

function sweep() {
  const out = []
  for (let t = utc(2000, 1, 1); t < utc(2031, 1, 1); t += 3600) out.push(t, t + 1799.5)
  const days = [[2026, 3, 8], [2026, 3, 9], [2026, 11, 1], [2026, 11, 2], [2025, 12, 31], [2026, 1, 1]]
  for (const r of [...(EARLY_CLOSE_ROWS || []), ...(HOLIDAY_ROWS || [])]) {
    const [y, m, d] = r.date.split('-').map(Number)
    if (y >= 2024 && y <= 2027) days.push([y, m, d])
  }
  for (const [y, m, d] of days) for (let t = utc(y, m, d) - 6 * 3600; t < utc(y, m, d) + 30 * 3600; t += 60) out.push(t)
  return out
}

describe('inExtendedSession: the day window', () => {
  it('gives the per-hour answer at every point of the sweep, in time order', () => {
    const pts = sweep()
    expect(pts.length).toBeGreaterThan(200000)
    const bad = []
    for (const t of pts) if (inExtendedSession(t) !== oracle(t) && bad.length < 5) bad.push([t, inExtendedSession(t), oracle(t)])
    expect(bad).toEqual([])
  })

  it('...and out of order (a window never answers for another day)', () => {
    const pts = sweep()
    let x = 7, bad = 0
    for (let i = 0; i < 40000; i++) {
      x = (x * 1103515245 + 12345) % 2147483648
      const t = pts[x % pts.length]
      if (inExtendedSession(t) !== oracle(t)) bad++
    }
    expect(bad).toBe(0)
  })

  it('half days end at close + 4 h, holidays and weekends are out, non-numbers stay in', () => {
    const half = (EARLY_CLOSE_ROWS || []).find((r) => r.date.startsWith('2026'))
    expect(half).toBeTruthy()
    const [y, m, d] = half.date.split('-').map(Number)
    const end = closeTime(half.date).getTime() / 1000 + 4 * 3600
    expect(inExtendedSession(end - 1)).toBe(true)
    expect(inExtendedSession(end)).toBe(false)
    expect(inExtendedSession(utc(y, m, d) + 3 * 86400 + 15 * 3600)).toBe(oracle(utc(y, m, d) + 3 * 86400 + 15 * 3600))
    expect(inExtendedSession(NaN)).toBe(true)
  })

  it('clampToExtendedSession keeps exactly the rows the per-hour read keeps', () => {
    const rows = sweep().map((t) => ({ t }))
    const kept = clampToExtendedSession(rows, 'AAPL')
    expect(kept.map((r) => r.t)).toEqual(rows.filter((r) => oracle(r.t)).map((r) => r.t))
  })
})
