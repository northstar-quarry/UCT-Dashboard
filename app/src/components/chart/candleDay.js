// app/src/components/chart/candleDay.js: the trading day a candle's CLOSE belongs to, for whatever writes that price down.
import { etDateOf } from './barTime'
import { parseTf } from './timeframes'
import { isTradingDay } from '../../lib/marketClock/sessionCalendar'

const DAY_MS = 86400000
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const plus = (day, n) => iso(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS)

/**
 * `t` as a candle carries it: unix seconds, a day as text, or that day's midnight UTC (a daily candle under the pointer).
 * An intraday candle: its day in New York (⚰️ by UTC one after 7 PM was dated tomorrow). A daily one: its day. A longer one
 * is named by the Friday of its week or the first day of its days, and closes on the last trading day of them (the names are
 * utils/resampleBars.js's own), never later than `today`.
 */
export function closeDayOf(t, tf, today) {
  const { unit, count, minutes } = parseTf(tf)
  if (minutes != null) return etDateOf(t)
  const from = typeof t === 'string' ? t.slice(0, 10) : iso(t * 1000)
  if (tf === 'D') return from
  const first = tf === 'W' ? plus(from, -4) : from
  const last = tf === 'W' ? from
    : unit === 'weeks' ? plus(from, (count - 1) * 7 + 1)
      : unit === 'months' ? iso(Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1 + count, 0))
        : plus(from, count - 1)
  let day = today < last ? today : last
  while (day > first && !isTradingDay(day)) day = plus(day, -1)
  return day
}
