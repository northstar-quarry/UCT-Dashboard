// app/src/components/chart/engine/__tests__/tvFirstBarChart.js: synthetic intraday charts for the TradingView-start rails.
import { nyDayOf, sessionOfDay } from '../tvRunStartStamp'

const DAY = 86400

/** Every session bar of `tf` minutes from New York day `fromIso` to `toIso` (both included), `drop(t, i)` leaves one out. */
export function sessionBars(fromIso, toIso, tf, extended, drop = () => false) {
  const out = []
  const last = Date.parse(`${toIso}T12:00:00Z`) / 1000
  for (let noon = Date.parse(`${fromIso}T12:00:00Z`) / 1000; noon <= last; noon += DAY) {
    const s = sessionOfDay(nyDayOf(noon), extended)
    if (!s) continue
    for (let t = s.open, i = 0; t < s.end; t += tf * 60, i += 1) {
      if (drop(t, i)) continue
      const p = 100 + 10 * Math.sin(out.length / 40) + (out.length % 7) * 0.3
      out.push({ t, o: p, h: p + 1, l: p - 1, c: p + 0.4, v: 1000 + (out.length % 13) })
    }
  }
  return out
}
export const at = (iso) => Date.parse(iso) / 1000
