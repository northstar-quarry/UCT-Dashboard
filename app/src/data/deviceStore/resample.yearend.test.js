// @vitest-environment node
// THE WEEK OF 2026-12-28 AND DECEMBER ON THE DAYS AFTER (2026-12-30; api/services/ffseed_wm_left_out.py). The copies of Thursday
// 2026-12-31's build leave both out as the period in progress; Friday 2027-01-01 is a holiday, so on Monday 2027-01-04 both are
// completed periods. One fixture with tests/test_ffseed_wm_year_end.py, which holds the same rows to /api/bars' real answers:
//   N1 on Friday, Saturday and Monday, before and after the first trade, the page draws the server's rows, all five values: the
//      week and the month from the daily's own days, whole, and beyond them only what Monday itself brings
//   N2 a name without a trade on Monday: the same rows, on the word of the server's own daily set
//   N3 the labels: ISO week 53 by its Friday, though it is a holiday
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { composeServed, periodKeyOf } from './resample'

const FIX = JSON.parse(readFileSync(fileURLToPath(new URL('./__fixtures__/wm_year_end.json', import.meta.url)), 'utf8'))
const unix = (k) => Date.UTC(Math.floor(k / 10000), Math.floor(k / 100) % 100 - 1, k % 100) / 1000
const et = (iso, hh, mm = 0) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5, mm)
const BUILD = '20270101T0244Z'
const cols = (rows, extra) => {
  const at = (j, f = (x) => x) => Float64Array.from(rows.map((r) => f(r[j])))
  return { t: at(0, unix), o: at(1), h: at(2), l: at(3), c: at(4), v: at(5), through: unix(20270101), build: BUILD, ...extra }
}
const pack = (tf) => cols(FIX[tf].ship, { pack: true, asof: FIX.asof, seriesFrom: 1798796000000 })
const daily = (more = [], extra = {}) => cols([...FIX.D, ...more], { whole: true, ...extra })
const rowsOf = (c) => [...c.t].map((t, i) => [t, c.o[i], c.h[i], c.l[i], c.c[i], c.v[i]])
const want = (rows) => rows.map((r) => [unix(r[0]), ...r.slice(1)])
const LAST = { W: 20270101, M: 20261201 }

describe('the last session of 2026 on the days after it', () => {
  it('N1 the server\'s rows, whole, and beyond them only Monday\'s own', () => {
    for (const tf of ['W', 'M']) {
      expect(FIX[tf].server.at(-1)[0]).toBe(LAST[tf])
      expect(FIX[tf].ship.some((r) => r[0] === LAST[tf]), 'CONTROL: the pack leaves it out').toBe(false)
      for (const [name, now, more] of [
        ['Thursday evening', et('2026-12-31', 21), []],
        ['Friday', et('2027-01-01', 10), []],
        ['Saturday', et('2027-01-02', 12), []],
        ['Monday before the open', et('2027-01-04', 8), []],
        ['Monday after its first trade', et('2027-01-04', 9, 45), [FIX.monday]],
      ]) {
        const { cols: got, why } = composeServed(pack(tf), daily(more), tf, now)
        expect(why, `${tf} ${name}`).toBe('ok')
        expect(rowsOf(got), `${tf} ${name}`).toEqual(want([...FIX[tf].server, ...(more.length ? [FIX[tf].next] : [])]))
      }
    }
  })
  it('N2 no trade on Monday: the same rows on the server\'s word, none without it', () => {
    const now = et('2027-01-04', 11)
    for (const tf of ['W', 'M']) {
      const said = daily([], { noDayRow: '2027-01-04', through: now / 1000 - 30 })
      expect(rowsOf(composeServed(pack(tf), said, tf, now).cols), tf).toEqual(want(FIX[tf].server))
      expect(composeServed(pack(tf), daily(), tf, now), tf).toEqual({ cols: null, why: 'wm-period' })
    }
  })
  it('N3 the labels', () => {
    const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
    for (const [day, week, month] of [['2026-12-24', '2026-12-25', '2026-12-01'], ['2026-12-28', '2027-01-01', '2026-12-01'],
      ['2026-12-31', '2027-01-01', '2026-12-01'], ['2027-01-04', '2027-01-08', '2027-01-01']]) {
      expect([iso(periodKeyOf(day, 'W')), iso(periodKeyOf(day, 'M'))], day).toEqual([week, month])
    }
  })
})
