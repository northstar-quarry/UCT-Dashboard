// (2026-12-30) `bar.session.halfDay`, `beforeHoliday` and `afterHoliday`: the exchange's calendar. A program asked to shade half
// days guessed them from the clock, a session late, and missed them where after-hours bars are shown.
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

const CAL = JSON.parse(readFileSync(path.join(path.resolve(process.cwd(), '..'), 'app/src/lib/marketClock/market_calendar.json'), 'utf8'))
const DAY = 86400000
let Q
beforeAll(async () => { Q = await loadSandbox() })
const bar = (t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })
const SRC = `indicator({ outputs: { h: {}, b: {}, a: {} }, compute(bar) { var s = bar.session, n = (x) => (x === null ? -1 : x ? 1 : 0)
  return { h: n(s.halfDay), b: n(s.beforeHoliday), a: n(s.afterHoliday) } } })`
const cols = (times) => { const r = runScript(Q, SRC, { bars: times.map(bar) }); return { h: [...r.columns.h], b: [...r.columns.b], a: [...r.columns.a] } }

describe('the exchange calendar in bar.session', () => {
  it('SC1 every session from 2000 to the end of the calendar, day for day', () => {
    const closed = new Set(CAL.holidays.map((h) => h.date)), half = new Set(CAL.early_closes.map((e) => e.date))
    const iso = (t) => new Date(t).toISOString().slice(0, 10), weekend = (t) => [0, 6].includes(new Date(t).getUTCDay())
    const step = (t, by) => { let x = t + by * DAY; while (weekend(x)) x += by * DAY; return iso(x) }
    const open = []
    for (let t = Date.UTC(2000, 0, 4); t < Date.parse(CAL.horizon); t += DAY) if (!weekend(t) && !closed.has(iso(t))) open.push(t)
    const got = cols(open)
    expect(got.h).toEqual(open.map((t) => (half.has(iso(t)) ? 1 : 0)))
    expect(got.a).toEqual(open.map((t) => (closed.has(step(t, -1)) ? 1 : 0)))
    // a closure nobody could know of the day before is never said to be coming
    const sudden = ['2001-09-10', '2004-06-10', '2012-10-26', '2018-12-04', '2025-01-08']
    const said = open.filter((t, i) => step(t, 1) <= CAL.horizon && (closed.has(step(t, 1)) ? 1 : 0) !== got.b[i]).map(iso)
    expect(said).toEqual(sudden)
    expect(open.length).toBeGreaterThan(7000)
  })
  it('SC2 on an intraday chart it is known from the first bar of the day, before and after hours too', () => {
    const at = (d, h, m) => Date.UTC(2026, 10, d, h + 5, m)          // Wed 25, Fri 27 (13:00 close), Mon 30 November 2026, EST
    const got = cols([at(25, 8, 0), at(25, 9, 30), at(27, 4, 0), at(27, 9, 30), at(27, 12, 55), at(27, 15, 0), at(30, 9, 30)])
    expect(got.h).toEqual([0, 0, 1, 1, 1, 1, 0])
    expect(got.b).toEqual([1, 1, 0, 0, 0, 0, 0])
    expect(got.a).toEqual([0, 0, 1, 1, 1, 1, 0])
  })
  it('SC3 a week is no one day, a weekend is no session, and before 2000 nothing is claimed', () => {
    const weeks = cols([0, 1, 2, 3].map((k) => Date.UTC(2026, 10, 16) + k * 7 * DAY))
    for (const k of ['h', 'b', 'a']) expect(weeks[k]).toEqual([-1, -1, -1, -1])
    expect(cols([Date.UTC(2026, 11, 26, 15), Date.UTC(2026, 11, 26, 16)])).toEqual({ h: [0, 0], b: [0, 0], a: [0, 0] })
    expect(cols([Date.UTC(1998, 10, 25), Date.UTC(1998, 10, 27)])).toEqual({ h: [-1, -1], b: [-1, -1], a: [-1, -1] })
  })
})
