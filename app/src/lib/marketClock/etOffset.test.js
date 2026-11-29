// F7 (2026-11-29): New York's offset, ET dates and session closes from a per-year transition table, checked to the second
// against a direct Intl read (the code they replace) over a dense sweep.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { etOffsetAtSec, rawEtOffsetSec, etTransitionIn, __resetEtOffset, __etOffsetYears, YEAR_MAX } from './etOffset'
import { etOffsetSec, etDateOf, toChartTime } from '../../components/chart/barTime'
import { closeTime, sessionAt, isTradingDay, EARLY_CLOSE_ROWS } from './sessionCalendar'

const H = 3600, D = 86400
const utc = (y, m, d, h = 0, mi = 0, s = 0) => Date.UTC(y, m - 1, d, h, mi, s) / 1000

// ── the oracles: the code this replaces, verbatim in effect ──
const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
function oldEtParts(instant) {
  const p = Object.fromEntries(PARTS.formatToParts(instant).map((x) => [x.type, x.value]))
  const hour = Number(p.hour) % 24
  return {
    isoDate: `${p.year}-${p.month}-${p.day}`,
    minutes: hour * 60 + Number(p.minute),
    wallAsUtcMs: Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), hour, Number(p.minute), Number(p.second)),
  }
}
function oldWallToInstant(isoDate, minutes) {
  const [y, m, d] = isoDate.split('-').map(Number)
  const wall = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60)
  let guess = wall
  for (let i = 0; i < 2; i += 1) guess = wall - (oldEtParts(new Date(guess)).wallAsUtcMs - guess)
  return guess
}
const oldEtDateOf = (sec) => new Date(Math.floor(sec + rawEtOffsetSec(Math.floor(sec))) * 1000).toISOString().slice(0, 10)

function sweep() {
  const out = []
  for (let t = utc(1990, 1, 1); t < utc(2041, 1, 1); t += H) out.push(t)                    // every hour, 51 years
  for (let t = utc(2026, 1, 1); t < utc(2027, 1, 1); t += 900) out.push(t + 7)              // every 15 min of 2026
  for (const [y, m, d] of [[2026, 3, 8], [2026, 11, 1], [2025, 3, 9], [2025, 11, 2]]) {     // both transitions, by the second
    for (let t = utc(y, m, d, 4); t < utc(y, m, d, 9); t++) out.push(t)                     // 00:00-05:00 ET either side
  }
  for (let y = 2000; y <= 2030; y++) for (let t = utc(y, 12, 31, 20); t < utc(y + 1, 1, 1, 8); t += 60) out.push(t)
  return out
}

beforeEach(() => __resetEtOffset())

describe('the offset table', () => {
  it('gives the Intl offset at every second of the sweep (both 2026 transitions second by second)', () => {
    const bad = []
    for (const t of sweep()) { const a = etOffsetAtSec(t), b = rawEtOffsetSec(t); if (a !== b && bad.length < 5) bad.push([t, a, b]) }
    expect(bad).toEqual([])
  })

  it('finds each 2026 transition at its exact second (02:00 EST -> 03:00 EDT; 02:00 EDT -> 01:00 EST)', () => {
    expect(etTransitionIn(utc(2026, 3, 8), utc(2026, 3, 8) + D - 1)).toBe(utc(2026, 3, 8, 7))
    expect(etTransitionIn(utc(2026, 11, 1), utc(2026, 11, 1) + D - 1)).toBe(utc(2026, 11, 1, 6))
    expect(etTransitionIn(utc(2026, 6, 1), utc(2026, 6, 1) + D - 1)).toBeNaN()
  })

  it('costs ~57 Intl calls per year, once: a year of days asks no more (it was two per day)', () => {
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
    for (let t = utc(2019, 1, 1); t < utc(2029, 1, 1); t += D) { etOffsetAtSec(t); etOffsetAtSec(t + D - 1) }
    const n = spy.mock.calls.length
    spy.mockRestore()
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThanOrEqual(10 * 60)
  })

  it('is bounded: past YEAR_MAX years the table is emptied, never grown', () => {
    for (let y = 1500; y < 1500 + YEAR_MAX + 50; y++) etOffsetAtSec(utc(y, 6, 1))
    expect(__etOffsetYears()).toBeLessThanOrEqual(YEAR_MAX)
    expect(__etOffsetYears()).toBeGreaterThan(0)
  })
})

describe('the readers built on it: the same answers as before', () => {
  it('barTime: etOffsetSec, toChartTime and etDateOf over the sweep', () => {
    const bad = []
    for (const t of sweep()) {
      const o = rawEtOffsetSec(t)
      if ((etOffsetSec(t) !== o || toChartTime(t) !== t + o || etDateOf(t) !== oldEtDateOf(t)) && bad.length < 5) bad.push(t)
    }
    expect(bad).toEqual([])
  })

  it('sessionCalendar: sessionAt over the sweep (each second of both 2026 transition nights included)', () => {
    const bad = []
    const PRE = 240, OPEN = 570, POST = 1200
    for (const t of sweep()) {
      if (t < utc(2000, 1, 1)) continue
      const p = oldEtParts(new Date(t * 1000))
      const want = !isTradingDay(p.isoDate) || p.minutes < PRE ? 'closed'
        : p.minutes < OPEN ? 'pre'
          : p.minutes < (closeTime(p.isoDate) ? oldEtParts(closeTime(p.isoDate)).minutes : 960) ? 'rth'
            : p.minutes < POST ? 'post' : 'closed'
      if (sessionAt(t * 1000) !== want && bad.length < 5) bad.push([t, sessionAt(t * 1000), want])
    }
    expect(bad).toEqual([])
  })

  it('sessionCalendar: closeTime on every early close (half days) and a year of normal days, as the Intl walk gave it', () => {
    const days = EARLY_CLOSE_ROWS.map((r) => [r.date, Number(r.close.slice(0, 2)) * 60 + Number(r.close.slice(3, 5))])
    for (let t = utc(2026, 1, 1); t < utc(2027, 1, 1); t += D) {
      const iso = new Date(t * 1000).toISOString().slice(0, 10)
      if (isTradingDay(iso) && !days.some((d) => d[0] === iso)) days.push([iso, 960])
    }
    expect(days.length).toBeGreaterThan(250)
    const bad = []
    for (const [iso, min] of days) {
      if (!isTradingDay(iso)) continue
      if (closeTime(iso).getTime() !== oldWallToInstant(iso, min) && bad.length < 5) bad.push(iso)
    }
    expect(bad).toEqual([])
  })
})
