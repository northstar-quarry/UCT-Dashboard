// THE BARS A RANGE BUTTON FRAMES (rangeSpan.js), pure. The buttons pressed on the real chart: StockChart.rangeNewYear.test.jsx.
//   N1 YTD around New Year on D, W, M and 5m, at six moments: the first bar it shows, or the least a range shows
//   N2 (what it was) the old arithmetic made the weekly and monthly ranges nought bars long at three of them
//   N3 the other buttons at those moments: where their own date says, never dead
//   N5 the same week in a year whose first Friday trades: the week's own date is a trading day of next year, and today decides
//   N4 a series that ended years ago, a replay, a week that ends on a holiday inside a year
//   W1, W3, W4 the arithmetic as before (moved here from rangeOptions.window.test.js); 3M on a yearly bar is not dead either
import { describe, it, expect } from 'vitest'
import { rangeSpan, rangeStartMs, MIN_RANGE_BARS } from './rangeSpan'
import { RANGE_OPTS, RANGE_REST_MS } from './rangeOptions'
import { sessionISO } from '../../data/deviceStore/sessions'

const ms = (iso) => Date.parse(`${iso}T00:00:00Z`)
/** Rows as the server dates them, 2024-01-02 to the session `last` (5m: from 2025-12-15; on `last` only the bars before `until`, ET minutes). */
function rowsTo(tf, last, until = 960) {
  const out = []
  for (const d = new Date(`${tf === '5' ? '2025-12-15' : '2024-01-02'}T12:00:00Z`); ; d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10)
    if (iso > last) break
    if (!sessionISO(iso)) continue
    if (tf === '5') {
      const open = new Date(`${iso}T09:30:00-0${iso > '2026-03-08' && iso < '2026-11-01' ? 4 : 5}:00`).getTime() / 1000
      for (let m = 570; m < (iso === last ? until : 960); m += 5) out.push({ t: open + (m - 570) * 60 })
      continue
    }
    const fri = new Date(d); fri.setUTCDate(fri.getUTCDate() + 5 - fri.getUTCDay())
    const t = tf === 'D' ? iso : tf === 'W' ? fri.toISOString().slice(0, 10) : `${iso.slice(0, 7)}-01`
    if (out.at(-1)?.t !== t) out.push({ t })
  }
  return out
}
const etDay = (t) => (typeof t === 'number' ? new Date((t - 5 * 3600) * 1000).toISOString().slice(0, 10) : t)
const LEAST = 'least'
// moment, today (ET), the newest session held, minutes of it (5m), then the first bar YTD shows on D / W / M / 5m
const MOMENTS = [
  ['Tue 29 December 2026', '2026-12-29', '2026-12-29', 840, '2026-01-02', '2026-01-02', '2026-01-01', '2026-01-02'],
  ['Thu 31 December 2026', '2026-12-31', '2026-12-31', 840, '2026-01-02', '2026-01-02', '2026-01-01', '2026-01-02'],
  ['Fri 1 January 2027, closed', '2027-01-01', '2026-12-31', 960, '2026-01-02', '2026-01-02', '2026-01-01', '2026-01-02'],
  ['Mon 4 January, before the open', '2027-01-04', '2026-12-31', 960, '2026-01-02', '2026-01-02', '2026-01-01', '2026-01-02'],
  ['Mon 4 January, in session', '2027-01-04', '2027-01-04', 660, LEAST, LEAST, LEAST, '2027-01-04'],
  ['Fri 29 January, in session', '2027-01-29', '2027-01-29', 660, '2027-01-04', '2027-01-08', LEAST, '2027-01-04'],
]
const TFS = ['D', 'W', 'M', '5']
const CASES = MOMENTS.flatMap(([name, today, last, until, ...want]) => TFS.map((tf, i) => [name, tf, { today, last, until, want: want[i] }]))

describe('YTD around New Year', () => {
  it.each(CASES)('N1 %s, %s', (_n, tf, { today, last, until, want }) => {
    const rows = rowsTo(tf, last, until)
    const s = rangeSpan('ytd', rows, { tf, intraday: tf === '5', today })
    const lastIdx = rows.length - 1
    expect(s.lastIdx).toBe(lastIdx)
    // (the number itself, not the constant: one bar would be a single candle across the whole chart)
    if (want === LEAST) { expect([s.windowBars, s.from]).toEqual([3, lastIdx - 3]); return }
    const first = Math.ceil(s.from)
    expect(etDay(rows[first].t), 'the first bar shown').toBe(want)
    expect(first - s.from, 'and it is whole').toBe(0.5)
    if (tf === '5') expect(etDay(rows[first - 1].t) < want, 'its first bar of the day').toBe(true)
    expect(s.windowBars).toBeGreaterThanOrEqual(MIN_RANGE_BARS)
  })

  it('N2 the old arithmetic: nought or under one bar on a weekly and a monthly chart', () => {
    const old = (rows) => { const last = ms(rows.at(-1).t); return (last - Date.UTC(new Date(last).getUTCFullYear(), 0, 1)) / ((last - ms(rows[0].t)) / (rows.length - 1)) }
    expect(old(rowsTo('W', '2026-12-29'))).toBe(0)
    expect(old(rowsTo('W', '2027-01-04'))).toBeLessThan(1.001)
    expect(old(rowsTo('M', '2027-01-29'))).toBe(0)
  })

  it.each(CASES)('N3 the other buttons, %s, %s', (_n, tf, { today, last, until }) => {
    if (tf === '5') return
    const rows = rowsTo(tf, last, until)
    for (const [label, val] of RANGE_OPTS) {
      if (val === 'ytd' || val === 'origin') continue
      const start = ms(rows.at(-1).t)
      const d = new Date(start)
      const cut = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - val, d.getUTCDate())
      expect(rangeStartMs(val, rows.at(-1).t, { tf, today }), label).toBe(cut)
      const s = rangeSpan(val, rows, { tf, today })
      const exact = rows.filter((r) => ms(r.t) >= cut).length - 1
      if (exact < rows.length - 1) expect(Math.abs(s.windowBars - exact), `${label}: bars`).toBeLessThan(4)
      expect(s.windowBars, label).toBeGreaterThanOrEqual(2.9)
    }
  })

  it('N5 a year that ends inside a week whose Friday trades: Tue 30 December 2025, the week dated 2 January 2026', () => {
    const rows = rowsTo('W', '2025-12-30')
    expect(rows.at(-1).t, 'NON-VACUITY').toBe('2026-01-02')
    expect(sessionISO('2026-01-02'), 'NON-VACUITY: a trading day').toBeTruthy()
    const start = (today) => rows[Math.ceil(rangeSpan('ytd', rows, { tf: 'W', today }).from)].t
    expect(start('2025-12-30')).toBe('2025-01-03')
    expect(start('2026-01-01'), 'New Year’s Day, before that Friday').toBe('2025-01-03')
    expect(rangeSpan('ytd', rows, { tf: 'W', today: '2026-01-02' }).windowBars, 'from that Friday on, the new year').toBe(3)
  })

  it('N4 an ended series shows its own last year; a replay the replay day’s; a week ending on Good Friday stays in its year', () => {
    const ended = rowsTo('D', '2025-05-09')
    const e = rangeSpan('ytd', ended, { tf: 'D', today: '2026-12-29' })
    expect(ended[Math.ceil(e.from)].t).toBe('2025-01-02')
    const replay = rowsTo('W', '2026-12-29')
    const r = rangeSpan('ytd', replay.filter((x) => x.t <= '2025-01-03'), { tf: 'W', today: '2024-12-31' })
    expect(replay[Math.ceil(r.from)].t, 'the week of the replay day is dated 2025-01-03, its day is in 2024').toBe('2024-01-05')
    const gf = rowsTo('W', '2026-04-02')
    expect(gf.at(-1).t, 'NON-VACUITY: a holiday').toBe('2026-04-03')
    expect(gf[Math.ceil(rangeSpan('ytd', gf, { tf: 'W', today: '2026-04-02' }).from)].t).toBe('2026-01-02')
  })
})

describe('the arithmetic as before', () => {
  const daily = (first, last) => { const out = []; for (let t = ms(first); t <= ms(last); t += 86400000) out.push({ t: new Date(t).toISOString().slice(0, 10) }); return out }
  it('W1 1Y of two years of rows: half of them back from the newest', () => {
    const rows = daily('2024-12-04', '2026-12-04')
    const w = rangeSpan(12, rows, { tf: 'D', today: '2026-12-04' })
    expect([Math.round(w.windowBars), Math.round(w.from)]).toEqual([365, rows.length - 1 - 365])
  })
  it('W3 a range longer than the history starts at the first bar, its span the range’s own', () => {
    const rows = daily('2026-06-04', '2026-12-04')
    const w = rangeSpan(60, rows, { tf: 'D', today: '2026-12-04' })
    expect(w.from).toBe(0)
    expect(w.windowBars).toBeGreaterThan(1800)
    expect(rangeSpan('ytd', rows, { tf: 'D', today: '2026-12-04' }).windowBars, 'YTD of a listing inside the year: blank to its left').toBeGreaterThan(rows.length)
  })
  it('W4 origin, one row and unordered or unreadable times answer null', () => {
    const o = { tf: 'D', today: '2026-12-04' }
    expect(rangeSpan('origin', daily('2026-06-04', '2026-12-04'), o)).toBe(null)
    expect(rangeSpan(12, [{ t: '2026-12-04' }], o)).toBe(null)
    expect(rangeSpan(12, [{ t: '2026-12-04' }, { t: '2026-12-04' }], o)).toBe(null)
    expect(rangeSpan('ytd', [{ t: '2026-01-04' }, { t: undefined }], o)).toBe(null)
    expect(rangeSpan(12, null, o)).toBe(null)
  })
  it('3M on yearly bars: the least a range shows, not a dead button', () => {
    const rows = [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map((y) => ({ t: `${y}-01-01` }))
    expect(rangeSpan(3, rows, { tf: '12M', today: '2026-12-04' }).windowBars).toBe(MIN_RANGE_BARS)
    expect(RANGE_REST_MS).toBeGreaterThan(0)
  })
})
