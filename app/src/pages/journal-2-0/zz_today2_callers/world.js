// A small market: what a stock did in each session, and from it the 5-minute bars (/api/bars tf=5: the newest 160 of 4:00 to 20:00)
// and the price row (/api/live-prices) as the server gives them at a moment.
import { isTradingDay } from '../../../lib/marketClock/sessionCalendar.js'

const OFF = 5                                   // New York in December and January: UTC-5
export const at = (day, h, m = 0) => Date.parse(`${day}T00:00:00Z`) + ((h + OFF) * 60 + m) * 60_000
const prevDay = (d) => new Date(Date.parse(`${d}T12:00:00Z`) - 864e5).toISOString().slice(0, 10)
export const before = (d) => { do d = prevDay(d); while (!isTradingDay(d)); return d }
export const wall = (ms) => { const w = new Date(ms - OFF * 3600e3); return { day: w.toISOString().slice(0, 10), min: w.getUTCHours() * 60 + w.getUTCMinutes() } }
const closeMin = (d) => (d === '2026-12-24' || d === '2026-11-27' ? 13 * 60 : 16 * 60)

/** days: { [session]: { pre: [minute, price][] | null, open, close, post: price | null } }; a day that is not in it did not trade. */
export function stock(days) {
  const bars = []
  for (const [d, s] of Object.entries(days)) {
    const put = (min, c) => bars.push({ t: (at(d, 0) + min * 60_000) / 1000, o: c, h: c, l: c, c, v: 100 })
    if (s.pre) for (let m = s.pre.from; m < 570; m += 5) put(m, s.pre.price + (s.open - s.pre.price) * ((m - s.pre.from) / Math.max(5, 570 - s.pre.from)))
    const end = closeMin(d)
    for (let m = 570; m < end; m += 5) put(m, s.open + (s.close - s.open) * ((m - 570) / (end - 575)))
    if (s.post != null) for (let m = end; m < 1200; m += 5) put(m, s.close + (s.post - s.close) * ((m - end + 5) / (1200 - end)))
  }
  bars.sort((a, b) => a.t - b.t)
  const barsAt = (now, n = 160) => bars.filter((b) => b.t * 1000 <= now).slice(-n)
  const closeOf = (d) => days[d]?.close
  const lastSessionBefore = (d) => { let x = before(d); while (x > '2026-01-01' && !days[x]) x = before(x); return x }

  /** holidayAware: the server of the branch fix/holiday-is-a-closed-day; false: the live one. */
  function rowAt(now, { holidayAware = false, closedRows = false } = {}) {
    const { day, min } = wall(now)
    const weekend = [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())
    const trading = isTradingDay(day)
    const session = weekend || (holidayAware && !trading) || min < 240 ? 'post_market' : min < 570 ? 'pre_market' : min < 960 ? 'regular' : 'post_market'
    const shown = trading && min >= 240 ? day : before(day)
    const today = bars.filter((b) => wall(b.t * 1000).day === day && b.t * 1000 <= now)
    const closedRow = (d) => {
      const p = lastSessionBefore(d)
      return { price: closeOf(d), change_pct: ((closeOf(d) - closeOf(p)) / closeOf(p)) * 100, prev_close: closeOf(p), day_close: closeOf(d), ext_price: null, ext_session: null, market_closed: true,
        session_close_at: (at(d, 0) + closeMin(d) * 60_000) / 1000 }
    }
    if (trading && session === 'pre_market') {
      const last = lastSessionBefore(day)
      if (!today.length) return closedRow(last)
      const px = today.at(-1).c
      return { price: px, change_pct: ((px - closeOf(last)) / closeOf(last)) * 100, prev_close: closeOf(last), day_close: null, ext_price: px, ext_session: 'pre_market', market_session: session }
    }
    if (trading && session === 'regular') {
      if (!today.length) return null
      const last = lastSessionBefore(day), px = today.at(-1).c
      return { price: px, change_pct: ((px - closeOf(last)) / closeOf(last)) * 100, prev_close: closeOf(last), day_close: px, ext_price: null, ext_session: null, market_session: session }
    }
    // evening, night, weekend, holiday: the session shown
    const d = days[shown] ? shown : lastSessionBefore(shown)
    if (closedRows || !days[shown]) return closedRow(d)
    const post = bars.filter((b) => { const w = wall(b.t * 1000); return w.day === shown && w.min >= closeMin(shown) && b.t * 1000 <= now })
    const p = lastSessionBefore(shown)
    return { price: closeOf(shown), change_pct: ((closeOf(shown) - closeOf(p)) / closeOf(p)) * 100, prev_close: closeOf(p), day_close: closeOf(shown),
      ext_price: post.length ? post.at(-1).c : null, ext_session: post.length ? (session === 'pre_market' ? 'pre_market' : 'post_market') : null, market_session: session }
  }
  return { bars, barsAt, rowAt, closeOf }
}
