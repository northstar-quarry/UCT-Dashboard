// ─── ⭐⭐⭐ (2026-12-27) WHICH OF A COIN'S BARS EACH BAR OF A STOCK'S CHART READS ────────────────────────────────────
//
// A coin trades every day of the year, and its day, week and month begin at 00:00 UTC (a week on Monday); its hours are counted from
// midnight UTC too. MEASURED on NYSE:RDDT by the time of the bar each read of `COINBASE:BTCUSD` lands on (hist-check-910: 1D, 694 bars;
// -914: 60 minutes, 878 bars; -915: 1W, 145 bars), one rule for every pair of timeframes:
//   * look-ahead off: the newest coin bar that was over when the chart's bar closed. A Tuesday reads Monday, a Monday reads Sunday, every
//     day of a week the week that ended on the Sunday before it, and the 09:30 hour of New York the coin's 09:00 hour;
//   * look-ahead on: the coin bar the chart's bar OPENED in, whole. On a weekly chart that is its first session's day.
// ⛔ The exchange's calendar has one part in it: a week or month of the chart opens and closes with its first and last session.
import { isTradingDay, covers } from '../../../../lib/marketClock/sessionCalendar.js'

const DAY = 86400000
const MINUTE = 60000
const at = (iso) => Date.parse(`${iso}T00:00:00Z`)
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const timeOf = (t) => (typeof t === 'number' ? t * 1000 : at(t))
/** The start of the period holding a moment (ms), and of the one after it. `code`: minutes, `D`, `W` or `M`. */
function spanOf(ms, code) {
  const day = ms - (ms % DAY)
  if (code === 'W') {
    const from = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY
    return [from, from + 7 * DAY]
  }
  if (code === 'M') {
    const d = new Date(day)
    return [Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)]
  }
  if (code === 'D') return [day, day + DAY]
  const step = Number(code) * MINUTE
  const from = day + Math.floor((ms - day) / step) * step
  return [from, from + step]
}

/** The coin's own bars of `code`, each `{bar, from, to}`, put together from `rows` (its bars in order, no longer than `code`'s). */
export function coinPeriods(rows, code) {
  const out = []
  for (const b of rows) {
    const [from, to] = spanOf(timeOf(b.t), code)
    const last = out[out.length - 1]
    if (!last || last.from !== from) { out.push({ bar: { ...b }, from, to }); continue }
    const p = last.bar
    if (b.h > p.h) p.h = b.h
    if (b.l < p.l) p.l = b.l
    p.c = b.c
    p.v += b.v
  }
  return out
}

const isSession = (ms) => { const d = iso(ms); return covers(d) ? isTradingDay(d) : ![0, 6].includes(new Date(ms).getUTCDay()) }
/** When a bar of the chart opens and closes, as far as a coin's bars are concerned: `[open, close]` (ms). `coinChart`: the chart is a coin's too. */
export function chartBarSpan(t, chartCode, coinChart = false) {
  if (typeof t === 'number' && !['D', 'W', 'M'].includes(chartCode)) return [t * 1000, t * 1000 + Number(chartCode) * MINUTE]
  const [from, to] = spanOf(timeOf(t), chartCode)
  if (coinChart) return [from, to]
  let a = from
  let b = to - DAY
  while (a < b && !isSession(a)) a += DAY
  while (b > a && !isSession(b)) b -= DAY
  // (a session of New York ends before midnight UTC, so the coin's day it ends in is never over by then)
  return [a, b + DAY - 1]
}

/**
 * @param {object[]} rows   the coin's bars, in order (`{t, o, h, l, c, v}`, `t` an ISO date or unix seconds)
 * @param {Array<[number, number]>} spans  the chart's bars (`chartBarSpan`)
 * @param {{code: string, ahead?: boolean, forming?: boolean}} how  `forming`: the chart's newest bar is still moving, and reads the coin's
 *   newest one as far as that has gone
 * @returns {{runBars: object[], index: Int32Array, moments: {open: number[], close: number[]}, early: number, stale: number}}
 *   `index` -1: before the coin's first bar held. `early`: how many of the chart's first bars are. `stale`: the first chart bar by whose close the
 *   coin had finished a bar that is not held yet, or -1
 */
export function coinRequest(rows, spans, { code, ahead = false, forming = false }) {
  const periods = coinPeriods(rows, code)
  const n = spans.length
  const index = new Int32Array(n).fill(-1)
  let k = -1
  let early = 0
  let stale = -1
  const newest = periods[periods.length - 1]
  const next = newest ? spanOf(newest.to, code) : null
  for (let i = 0; i < n; i += 1) {
    const [open, close] = spans[i]
    if (ahead) while (k + 1 < periods.length && periods[k + 1].from <= open) k += 1
    else while (k + 1 < periods.length && periods[k + 1].to <= close) k += 1
    index[i] = forming && i === n - 1 && periods.length ? periods.length - 1 : k
    if (index[i] < 0) early = i + 1
    if (stale < 0 && next && (ahead ? next[0] <= open : next[1] <= close)) stale = i
  }
  return { runBars: periods.map((p) => p.bar), index, moments: { open: periods.map((p) => p.from), close: periods.map((p) => p.to) }, early, stale }
}
