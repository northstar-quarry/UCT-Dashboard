// The days of a screen, laid out: which labels fit under them, and where one stretch of them ends. Pure.
import { formatSessionDate } from '../../../../lib/presentation/presentationDates'

const LEAST = 5 // fewer counted days than this have no middle worth a line

/** The names under the days: a month at its first day (January with its year), or for a month's worth the first day of each
 *  week. `at(i)`: a day's middle in pixels; `wide(text)`: how wide a name is. One that would touch the last or an edge is left out. */
export function dayNames(days, { at, wide, left, right }) {
  const weekly = days.length <= 31, out = []
  const weekOf = d => Math.floor((Date.parse(`${d}T00:00:00Z`) / 864e5 + 3) / 7)
  const starts = i => i > 0 && (weekly ? weekOf(days[i].d) !== weekOf(days[i - 1].d) : days[i].d.slice(0, 7) !== days[i - 1].d.slice(0, 7))
  let from = left
  for (let i = 0; i < days.length; i++) {
    if (!starts(i)) continue
    const d = days[i].d, text = weekly ? formatSessionDate(d) : d.slice(5, 7) === '01' ? d.slice(0, 4) : formatSessionDate(d).split(' ')[0]
    const half = wide(text) / 2, x = at(i)
    if (x - half < from || x + half > right) continue
    out.push({ i, x, text })
    from = x + half + 10
  }
  return out
}

/** Runs of days that can be compared: [{ from, to, median }]. The archive holds more stocks from some day on, and a middle
 *  drawn across that day would be of two different markets. */
export function stretchesOf(days, value) {
  const runs = []
  days.forEach((d, i) => { if (!runs.length || d.cut) runs.push({ from: i, to: i }); else runs.at(-1).to = i })
  return runs.map(r => {
    const v = days.slice(r.from, r.to + 1).map(value).filter(Number.isFinite).sort((a, b) => a - b), m = v.length >> 1
    return { ...r, median: v.length < LEAST ? null : v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2 }
  })
}
