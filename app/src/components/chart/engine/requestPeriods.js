// app/src/components/chart/engine/requestPeriods.js
//
// ⭐⭐⭐ ENGINE 138 — THE LONG PERIODS A REQUEST MAY NAME ON A DAILY CHART, AND THE MOMENTS A REQUESTED BAR OPENS AND CLOSES.
//
// MEASURED (`hist-check-61`, NYSE:RDDT 1D from its first bar, 692 bars, and AMEX:SPY 1D, 1,322 bars; look-ahead off and
// on, each period's open, high, close, `high[1]` and `bar_index`):
//   * `3M` / `6M` / `12M`  the calendar quarter, half and year;
//   * `4D` / `5D` / `10D`  the sessions of a calendar YEAR taken in fours, fives and tens from its first one: the count
//     starts again every January (2026-12-22 ends a `5D` bar on both symbols), whatever day the symbol was listed;
//   * `2W`                 the weeks of a year taken in pairs from its first Monday (a week belongs to its Monday's year).
// The count is of TradingView's OWN sessions (`tradingViewSession.js`: no closure before 2000, not the 11 September 2001
// week, not Hurricane Sandy). SPY's `bar_index` says so back to 1993: its first captured bar, 2021-09-17, stands in the
// 1,824th `4D` bar, the 1,471st `5D`, the 748th `10D`, the 750th `2W`, the 114th `3M`, the 57th `6M`, the 28th `12M` (from
// 0), and this rule counts the same seven numbers over SPY's days.
// ⭐⭐ ENGINE 141 (`hist-check-63`, RDDT and SPY): `2D`, `3D` and `15D` are the same count of a year's sessions, `3W` its weeks in
// threes from its first Monday, `2M` its months in pairs. ⛔ EXACTLY THESE TWELVE: another length is refused by name.
//
// The moments (`hist-check-60`, RDDT 1D with weekly and monthly requests, SPY's too): `time` of a requested week or month
// is 09:30 New York of the first session its calendar holds, before the listing included, and `time_close` the close of
// its last (13:00 on a half day), the unfinished one's scheduled close. That is `computePeriodCalendar`'s answer. A quarter,
// a year, five sessions and a fortnight answer the same way (`hist-check-63` a1 to a8), so every period here does.

import { computeClock, computePeriodCalendar } from '../indicators.js'
import { tradingViewCloseMinute } from '../../../lib/marketClock/tradingViewSession.js'

/** The periods beyond a week or a month a request may name, on a daily chart only. */
export const REQUEST_LONG_PERIODS = Object.freeze(['2D', '3D', '4D', '5D', '10D', '15D', '2W', '3W', '2M', '3M', '6M', '12M'])
const LONG = new Set(REQUEST_LONG_PERIODS)
export const isRequestLongPeriod = (code) => LONG.has(code)

const _sessions = new Map()
/** How many TradingView sessions of its year stand before the day `iso`. */
function sessionsBefore(iso) {
  const y = Number(iso.slice(0, 4))
  let at = _sessions.get(y)
  if (!at) {
    at = new Map()
    let count = 0
    for (let m = 1; m <= 12; m += 1) {
      for (let d = 1; d <= new Date(Date.UTC(y, m, 0)).getUTCDate(); d += 1) {
        const ymd = y * 10000 + m * 100 + d
        at.set(ymd, count)
        if (tradingViewCloseMinute(ymd) !== null) count += 1
      }
    }
    _sessions.set(y, at)
  }
  return at.get(Number(iso.replace(/-/g, '')))
}

const DAY = 86400000
/** The period of `code` a day stands in, as a key. */
export function longPeriodBucket(iso, code) {
  const year = iso.slice(0, 4)
  const month = Number(iso.slice(5, 7)) - 1
  if (code === '12M') return year
  if (code === '6M') return `${year}-H${Math.floor(month / 6) + 1}`
  if (code === '3M') return `${year}-Q${Math.floor(month / 3) + 1}`
  // ⭐⭐ ENGINE 157 — any number of months, weeks or sessions (`hist-check-686`, RDDT 1D: 4M to 11M, 4W, 5W, 6D, 7D and 20D, and 13M, which is a year)
  if (/M$/.test(code)) return `${year}-${code}${Math.floor(month / Number(code.slice(0, -1)))}`
  if (/W$/.test(code)) {
    const day = Date.parse(`${iso}T00:00:00Z`)
    const monday = new Date(day - ((new Date(day).getUTCDay() + 6) % 7) * DAY)
    const y = monday.getUTCFullYear()
    const jan1 = new Date(Date.UTC(y, 0, 1))
    const first = Date.UTC(y, 0, 1) + ((8 - jan1.getUTCDay()) % 7) * DAY
    return `${y}-F${Math.floor((monday.getTime() - first) / (Number(code.slice(0, -1)) * 7 * DAY))}`
  }
  return `${year}-${code}${Math.floor(sessionsBefore(iso) / Number(code.slice(0, -1)))}`
}

/** Are these days all sessions of the calendar the rules above count? (a coin's Saturday, an exchange with other holidays: no) */
export const knownSessions = (days) => days.every((d) => typeof d === 'string' && tradingViewCloseMinute(Number(d.replace(/-/g, ''))) !== null)

/** Do these days stand in periods of `code` this calendar counts? Sessions are counted one by one; weeks and months ask only
 *  that no day is a Saturday or a Sunday (a coin's, a currency's Sunday open). */
export const longPeriodPlaces = (days, code) => (/D$/.test(code) ? knownSessions(days)
  : days.every((d) => { const w = typeof d === 'string' ? new Date(`${d}T00:00:00Z`).getUTCDay() : 0; return w > 0 && w < 6 }))

/** The first and the last session of the period of `code` a session stands in. */
function periodEnds(iso, code) {
  const key = longPeriodBucket(iso, code)
  const reach = (step) => {
    let last = iso
    for (let at = Date.parse(`${iso}T00:00:00Z`) + step; ; at += step) {
      const d = new Date(at).toISOString().slice(0, 10)
      if (longPeriodBucket(d, code) !== key) return last
      if (tradingViewCloseMinute(Number(d.replace(/-/g, ''))) !== null) last = d
    }
  }
  return [reach(-DAY), reach(DAY)]
}

/** `time` and `time_close` of each requested bar in milliseconds, or null where they are not known. `days` is the day each bar
 *  carries (a week's or a month's last session), `code` the request's period (`'D'`, `'W'`, `'M'` or a long one). */
export function requestedBarMoments(days, code) {
  if (!(['D', 'W', 'M'].includes(code) || LONG.has(code)) || !knownSessions(days)) return null
  if (LONG.has(code)) {
    const ends = days.map((d) => periodEnds(d, code))
    const open = computeClock(ends.map((e) => ({ t: e[0] })), 'D').time
    const close = computeClock(ends.map((e) => ({ t: e[1] })), 'D').timeclose
    return { open: open.map((s) => s * 1000), close: close.map((s) => s * 1000) }
  }
  const bars = days.map((t) => ({ t }))
  if (code === 'D') {
    const clock = computeClock(bars, 'D')
    return { open: clock.time.map((s) => s * 1000), close: clock.timeclose.map((s) => s * 1000) }
  }
  const cal = computePeriodCalendar(bars, 'D')
  return cal && { open: cal.open[code].map((s) => s * 1000), close: cal.close[code].map((s) => s * 1000) }
}
