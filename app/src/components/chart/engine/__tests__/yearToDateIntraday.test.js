// ⭐⭐ (2026-12-12, canary session_seasonal-006) YEAR TO DATE ON AN INTRADAY CHART. No window reaches back a year of 5-minute bars,
// and the event may not be on them at all: the total is read off the symbol's DAILY bars as of the last finished day
// (`tf(cumSince(…), "D")`), and today's part is added from this chart's own bars (`cumSince(…, sessionfirst)`). On the first
// session of a year the finished day is LAST year's, so only today's part counts (`tf(year, "D") == year`).
// Every number by hand. Python twin: `tests/test_year_to_date_intraday.py`.
import { describe, expect, it } from 'vitest'
import { astLaneColumns, chartClockReport } from '../astColumns.js'
import { dailyReadSupplyFor } from '../dailyReadSupply.js'
import { frameKey } from '../mtfProjection.js'
import { parseFormula } from '../ast/parse.js'

const days = []
for (let d = Date.UTC(2023, 10, 1); days.length < 320; d += 86400000) if (![0, 6].includes(new Date(d).getUTCDay())) days.push(new Date(d).toISOString().slice(0, 10))
const daily = days.map((t, i) => ({ t, o: 10, h: 12, l: 9, c: 11, v: 100 + i }))
const NEW_YEAR = days.indexOf('2025-01-01')
const FROM = NEW_YEAR - 4
const bars = days.slice(FROM).flatMap((t) => [0, 5, 10].map((m) => ({ t: Date.parse(`${t}T15:00:00Z`) / 1000 + m * 60, o: 1, h: 2, l: 1, c: 1.5, v: 7 })))
const YTD = '(tf(year, "D") == year ? tf(cumSince(volume, year != year[1]), "D") : 0) + cumSince(volume, sessionfirst)'
const run = (f, rows = daily) => {
  const p = parseFormula(f); if (!p.ok) throw new Error(p.error)
  const def = { id: 'u_ytd', plots: [{ key: 'a' }], meta: {}, compute: { kind: 'ast', fn: 'x', trees: { a: p.ast } } }
  const s = dailyReadSupplyFor(def, new Map([[frameKey('D', 'X'), { bars: rows, status: 'available', newestBarIsForming: false }]]), 'X', '5')
  const cols = astLaneColumns(def, bars, {}, { tf: '5', dailyFrame: s.frame })
  return { a: Array.from(cols.a), said: ((chartClockReport(cols) || {}).withheld || []).map((w) => w.code) }
}
/** The year's volume through the end of day `i`. */
const through = (i) => daily.slice(0, i + 1).filter((b) => b.t.slice(0, 4) === days[i].slice(0, 4)).reduce((x, b) => x + b.v, 0)

describe('year to date on 5-minute bars', () => {
  it('the daily read is the total as of the last finished day, on every bar, and nothing is said to be missing', () => {
    const { a, said } = run('tf(cumSince(volume, year != year[1]), "D")')
    expect(a).toEqual(bars.map((_, i) => through(FROM + Math.floor(i / 3) - 1)))
    expect(said, 'its daily history starts with two blank months, which this chart does not show').toEqual([])
  })
  it('with today\'s part it counts every bar so far this year, and starts again on the first session of a new year', () => {
    const { a } = run(YTD)
    const want = bars.map((_, i) => {
      const d = FROM + Math.floor(i / 3)
      return (d === NEW_YEAR ? 0 : through(d - 1)) + 7 * ((i % 3) + 1)
    })
    expect(a.slice(0, 3).every(Number.isNaN), 'the chart\'s first day: its own start is not known').toBe(true)
    expect(a.slice(3)).toEqual(want.slice(3))
  })
  it('CONTROL: where the daily bars hold no such event the reason is still said, and nothing is drawn', () => {
    const { a, said } = run('tf(cumSince(volume, year != year[1]), "D")', daily.filter((b) => b.t >= '2024-02-01' && b.t < '2025-01-01'))
    expect(a.slice(0, 12).every(Number.isNaN)).toBe(true)
    expect(said).toContain('vwap:before-first-anchor')
  })
})
