// @vitest-environment node
// W / M FROM THE DEVICE IN PRE-MARKET (2026-12-14): resample.periodKnown / sessionBegunSince, SESSION_BEGUN_MIN.
// The server's rule, matched here: before the 09:30 REGULAR OPEN its daily holds no row dated today, whatever has traded
// pre-market (bars_live_store._daily_poll_once writes nothing until massive._regular_session_has_opened_today), and its
// W / M are that daily resampled (bars_fetch._wm_required_daily_ymd: the previous session is current before the open;
// periods keyed by bars_fetch._wm_key_of, the week's Friday and the month's 1st). So in pre-market the period in progress
// is exactly the days the copy already holds, and the device's W / M must equal that resample bar for bar.
//   P1 Monday pre-market, a new week and no trade yet: the weeks end with last week's, not forming; known
//   P2 Monday pre-market WITH pre-market trades: the live overlay hands out no D row before the open, so the same answer
//   P3 the 1st of a month pre-market: no bar for the new month (a Tuesday, and a Monday that starts a week too)
//   P4 mid-week pre-market: the week in progress holds Monday + Tuesday and is forming
//   P5 the boundary is the open: 09:29 known, 09:30 not without today's row, known with it; a holiday is no session
//   P6 the pack door (composeServed): before the open the pack's rows, untouched, need no D copy
import { describe, it, expect } from 'vitest'
import { composeServed, deriveServed, periodKnown, sessionBegunSince, SESSION_BEGUN_MIN } from './resample'
import { createLiveOverlay } from './live'
import { sessionISO, prevSessionISO } from './sessions'

const DAY = 86400
const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
/** ET wall clock → epoch ms (`off`: 5 in EST, 4 in EDT). */
const et = (d, hh, mm = 0, off = 5) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + off, mm)

/** A WHOLE D copy of every session from `first` to `last`, with prices that move (so every bucket's O/H/L/C/V shows). */
function dailyCols(first, last) {
  const t = []
  for (let x = dayUnix(first); x <= dayUnix(last); x += DAY) if (sessionISO(iso(x))) t.push(x)
  const n = t.length
  const cols = { t: Float64Array.from(t), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) }
  for (let i = 0; i < n; i++) {
    const base = 100 + 7 * Math.sin(i / 3) + i * 0.05
    cols.o[i] = Math.round(base * 100) / 100
    cols.c[i] = Math.round((base + 1.5 * Math.cos(i)) * 100) / 100
    cols.h[i] = Math.max(cols.o[i], cols.c[i]) + 0.75 + (i % 4)
    cols.l[i] = Math.min(cols.o[i], cols.c[i]) - 0.5 - (i % 3)
    cols.v[i] = 1_000_000 + i * 1_337
  }
  cols.through = t[n - 1] + DAY
  cols.whole = true
  return cols
}

/** THE SERVER'S ANSWER, written independently of resample.js: its daily before the open (every row up to the previous
 *  session; nothing dated today), grouped by bars_fetch._wm_key_of (W: the ISO week's Friday, M: the month's 1st), each
 *  period open = its first day's, high / low the extremes, close its last day's, volume the sum. */
function serverWm(d, tf, today) {
  const cutoff = prevSessionISO(today)
  const keyOf = (s) => {
    if (tf === 'M') return `${s.slice(0, 8)}01`
    const t = dayUnix(s)
    const wd = new Date(t * 1000).getUTCDay() || 7
    return iso(t + (5 - wd) * DAY)
  }
  const out = []
  for (let i = 0; i < d.t.length; i++) {
    const s = iso(d.t[i])
    if (s > cutoff) continue
    const k = keyOf(s)
    const p = out[out.length - 1]
    if (p && p.k === k) { p.h = Math.max(p.h, d.h[i]); p.l = Math.min(p.l, d.l[i]); p.c = d.c[i]; p.v += d.v[i] } else out.push({ k, o: d.o[i], h: d.h[i], l: d.l[i], c: d.c[i], v: d.v[i] })
  }
  return out
}
const rowsOf = (c) => Array.from(c.t, (t, i) => ({ k: iso(t), o: c.o[i], h: c.h[i], l: c.l[i], c: c.c[i], v: c.v[i] }))

function expectServer(d, tf, nowMs, today) {
  const { cols, why } = deriveServed(d, tf, nowMs)
  expect(why).toBe('ok')
  expect(rowsOf(cols)).toEqual(serverWm(d, tf, today))
  return cols
}

describe('P1 Monday pre-market, a new week, no trade yet', () => {
  const MON = '2026-12-14'
  const d = dailyCols('2026-03-02', '2026-12-11')                         // the Friday-night copy
  for (const [hh, mm] of [[4, 0], [6, 40], [9, 29]]) {
    it(`${hh}:${String(mm).padStart(2, '0')} ET: W and M are the server's, the last week is Friday's and not forming`, () => {
      const now = et(MON, hh, mm)
      expect(periodKnown(d, now)).toBe(true)
      const w = expectServer(d, 'W', now, MON)
      expect(iso(w.t[w.t.length - 1])).toBe('2026-12-11')                 // no bar for the week of 12-14 before the open
      expect(w.forming).toBeUndefined()
      const m = expectServer(d, 'M', now, MON)
      expect(iso(m.t[m.t.length - 1])).toBe('2026-12-01')
      expect(m.forming).toBe('M')                                         // December is still in progress
      expect(m.through).toBe(d.through)
    })
  }
})

describe('P2 Monday pre-market WITH pre-market trades', () => {
  const MON = '2026-12-14'
  const FRI = '2026-12-11'
  it('the overlay hands out no D row before the open (the server writes none), so W / M are the copy\'s days alone', () => {
    const overlay = createLiveOverlay({})
    overlay.sink.reset({ day: MON })
    const pm = Math.floor(et(MON, 6, 35) / 1000)                          // a 06:35 ET pre-market print
    overlay.sink.upsert('AAA', '1', { t: pm, o: 140, h: 150, l: 90, c: 145, v: 50_000 })
    overlay.sink.upsert('AAA', 'D', { t: dayUnix(MON), o: 140, h: 150, l: 90, c: 145, v: 50_000 })
    overlay.sink.frameDone({ day: MON, minute: pm / 60 + 4, withAv: true, dailyOk: true })
    const today = overlay.read('AAA', 'D', FRI)
    expect(overlay.why('AAA', 'D', FRI)).toBe('ok')
    expect(today.cols).toBeNull()                                         // nothing dated Monday joins the copy
    const d = dailyCols('2026-03-02', FRI)
    const now = et(MON, 6, 40)
    const w = expectServer(d, 'W', now, MON)
    expect(Math.max(...w.h)).toBeLessThan(150)                            // the pre-market high is in no bar
    expect(Math.min(...w.l)).toBeGreaterThan(90)
    expectServer(d, 'M', now, MON)
  })
})

describe('P3 the first day of a month, pre-market', () => {
  it('Tuesday 12-01 07:00 ET: November is the last month (complete), the week holds Monday 11-30 alone and forms', () => {
    const DAY1 = '2026-12-01'
    const d = dailyCols('2026-03-02', '2026-11-30')
    const now = et(DAY1, 7)
    const m = expectServer(d, 'M', now, DAY1)
    expect(iso(m.t[m.t.length - 1])).toBe('2026-11-01')
    expect(m.forming).toBeUndefined()
    const w = expectServer(d, 'W', now, DAY1)
    expect(iso(w.t[w.t.length - 1])).toBe('2026-12-04')
    expect(w.o[w.t.length - 1]).toBe(d.o[d.t.length - 1])
    expect(w.v[w.t.length - 1]).toBe(d.v[d.t.length - 1])
    expect(w.forming).toBe('W')
  })
  it('Monday 06-01 (EDT) 08:00 ET, a new week AND a new month: neither has a bar yet', () => {
    const DAY1 = '2026-06-01'
    const d = dailyCols('2025-10-01', '2026-05-29')
    const now = et(DAY1, 8, 0, 4)
    expect(periodKnown(d, now)).toBe(true)
    const m = expectServer(d, 'M', now, DAY1)
    expect(iso(m.t[m.t.length - 1])).toBe('2026-05-01')
    expect(m.forming).toBeUndefined()
    const w = expectServer(d, 'W', now, DAY1)
    expect(iso(w.t[w.t.length - 1])).toBe('2026-05-29')
    expect(w.forming).toBeUndefined()
  })
})

describe('P4 mid-week, pre-market', () => {
  it('Wednesday 12-09 08:15 ET: the week in progress is Monday + Tuesday, forming; the month too', () => {
    const WED = '2026-12-09'
    const d = dailyCols('2026-03-02', '2026-12-08')
    const now = et(WED, 8, 15)
    const w = expectServer(d, 'W', now, WED)
    const k = w.t.length - 1, n = d.t.length
    expect(iso(w.t[k])).toBe('2026-12-11')
    expect(w.o[k]).toBe(d.o[n - 2])
    expect(w.c[k]).toBe(d.c[n - 1])
    expect(w.v[k]).toBe(d.v[n - 2] + d.v[n - 1])
    expect(w.forming).toBe('W')
    expect(expectServer(d, 'M', now, WED).forming).toBe('M')
  })
})

describe('P5 the boundary is the regular open', () => {
  const WED = '2026-12-09'
  const thruTue = dailyCols('2026-03-02', '2026-12-08')
  it('SESSION_BEGUN_MIN is 09:30 ET', () => expect(SESSION_BEGUN_MIN).toBe(9 * 60 + 30))
  it('09:29 known; 09:30 without Wednesday\'s row NOT known (the server writes it from the open); with it, known', () => {
    expect(periodKnown(thruTue, et(WED, 9, 29))).toBe(true)
    expect(periodKnown(thruTue, et(WED, 9, 30))).toBe(false)
    expect(deriveServed(thruTue, 'W', et(WED, 9, 30)).why).toBe('wm-period')
    expect(periodKnown(dailyCols('2026-03-02', WED), et(WED, 9, 30))).toBe(true)
    expect(sessionBegunSince('2026-12-08', et(WED, 9, 29))).toBe(false)
    expect(sessionBegunSince('2026-12-08', et(WED, 9, 30))).toBe(true)
  })
  it('a copy a session short is refused in pre-market too (Tuesday is missing on Wednesday morning)', () => {
    const d = dailyCols('2026-03-02', '2026-12-07')
    expect(periodKnown(d, et(WED, 7))).toBe(false)
    expect(sessionBegunSince('2026-12-07', et(WED, 7))).toBe(true)
  })
  it('Christmas (no session): the copy ends 12-24, known all day', () => {
    expect(periodKnown(dailyCols('2026-03-02', '2026-12-24'), et('2026-12-25', 10))).toBe(true)
  })
})

describe('P6 the pack door, before the open', () => {
  it('Monday 06:40 ET, a pack as of Friday: its rows untouched, no D copy needed, nothing forming', () => {
    const fridays = Array.from({ length: 30 }, (_, i) => dayUnix('2026-12-11') - (29 - i) * 7 * DAY)
    const n = fridays.length
    const w = { t: Float64Array.from(fridays), o: new Float64Array(n).fill(5000), h: new Float64Array(n).fill(5002),
      l: new Float64Array(n).fill(4999), c: new Float64Array(n).fill(5001), v: new Float64Array(n).fill(7e6),
      through: dayUnix('2026-12-11') + DAY, whole: true, pack: true, asof: '2026-12-11', build: '20261212T0130Z' }
    const { cols, why } = composeServed(w, null, 'W', et('2026-12-14', 6, 40))
    expect(why).toBe('ok')
    expect([...cols.t]).toEqual([...w.t])
    expect([...cols.c]).toEqual([...w.c])
    expect(cols.forming).toBeUndefined()
    expect(composeServed(w, null, 'W', et('2026-12-14', 9, 30)).why).toBe('no-daily')   // from the open the D copy decides
  })
})
