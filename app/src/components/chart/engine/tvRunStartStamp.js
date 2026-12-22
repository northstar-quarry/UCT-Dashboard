// app/src/components/chart/engine/tvRunStartStamp.js
//
// ─── WHERE TRADINGVIEW'S RUN OF A SCRIPT STARTS ON THIS CHART, OR WHY THAT IS NOT CERTAIN ─────────────────────────
//
// The chart's half of history parity (`docs/pine/HISTORY-PARITY.md` section 10; the lane's half is `tvRunWindow.js`).
// `tvRunStart.js` holds TradingView's rule: an intraday run starts on the first bar of the week, month or year that
// holds the 20,000th newest bar of the chart's own session. That rule counts bars, so it names TradingView's bar only
// where our bars and TradingView's are the same in number. This module asks it for THIS chart and answers "proven"
// only when nothing about the count is in doubt:
//   · the symbol is a US-listed stock or fund (the sessions and the exchange calendar below are theirs);
//   · every session slot our bars leave empty over the counted stretch widens the range of the count, a missing trading
//     day in full (the exchange calendar knows holidays and half days), so a thin name is refused and never drawn a
//     block off;
//   · the bar it lands on is the opening slot of the block's first trading day: an earlier bar cannot exist there.
// ⛔ One block off looks normal and is wrong for thousands of bars (docs/plans/2026-12-22-pine-after-the-listing.md),
// so every doubt is a refusal, with the sentence a member reads (`why`).
//
// ⭐ THE LATCH. A start once proven stays while the chart holds its bar: a new bar, a scroll back or a reload does not
// move it. Kept for the page, and for a reload on the same New York day in `sessionStorage`; the next day's load asks
// again, because TradingView's own start moves a block at a time.

import { tvRunStart, TV_CHUNK_BY_TF, TV_INTRADAY_CAP_BOUNDS } from './tvRunStart.js'
import { indexOfTime, secondsOfBar } from './tvRunWindow.js'
import { etOffsetAtSec } from '../../../lib/marketClock/etOffset.js'
import { closeTime, covers, isTradingDay } from '../../../lib/marketClock/sessionCalendar.js'

const TZ = 'America/New_York'
const DAY = 86400
const ETH_OPEN = 4 * 3600
const RTH_OPEN = 9.5 * 3600
const POST = 4 * 3600                       // the extended session ends four hours after the close (17:00 on a half day)

/** The New York day number (days since 1970-01-01) of an instant in unix seconds. */
export const nyDayOf = (t) => Math.floor((t + etOffsetAtSec(t)) / DAY)
const isoOf = (day) => new Date(day * DAY * 1000).toISOString().slice(0, 10)

/** The session of a New York day as `{open, end}` in unix seconds, or null on a closed day. */
export function sessionOfDay(day, extended) {
  const iso = isoOf(day)
  if (!isTradingDay(iso)) return null
  const close = closeTime(iso).getTime() / 1000
  const midnight = day * DAY - etOffsetAtSec(close)
  return { open: midnight + (extended ? ETH_OPEN : RTH_OPEN), end: extended ? close + POST : close }
}

/** The first index at or after `lo` whose time is `t` or later (`times` ascending). */
function lowerBound(times, t, lo = 0) {
  let a = lo
  let b = times.length
  while (a < b) {
    const mid = (a + b) >> 1
    if (times[mid] < t) a = mid + 1
    else b = mid
  }
  return a
}

/**
 * How far our bar count over `times[from..]` could be from another vendor's: for every trading day it spans, the
 * session's slots less the bars held (a day we hold nothing on counts in full; the newest day only up to its newest bar),
 * and every bar outside a session. `Infinity` where the calendar does not reach: then nothing can be said.
 */
export function countDoubt(times, tf, extended, from) {
  const step = Number(tf) * 60
  const n = times.length
  const last = times[n - 1]
  let doubt = 0
  let i = from
  for (let day = nyDayOf(times[from]); i < n; day += 1) {
    if (!covers(isoOf(day))) return Infinity
    const s = sessionOfDay(day, extended)
    if (!s) continue
    const inside = lowerBound(times, s.open, i)
    doubt += inside - i
    i = inside
    if (i === n) break
    const next = lowerBound(times, s.end, i)
    const begin = i === from ? times[from] : s.open          // the counted stretch cuts its first day, not the session
    const slots = next === n ? Math.floor((last - begin) / step) + 1 : Math.ceil((s.end - begin) / step)
    doubt += Math.abs(slots - (next - i))
    i = next
  }
  return doubt
}

/** Is `t` the opening slot of the first trading day of its week, month or year? */
export function opensItsBlock(t, chunk, extended) {
  const day = nyDayOf(t)
  const s = sessionOfDay(day, extended)
  if (!s || t !== s.open) return false
  const d = new Date(day * DAY * 1000)
  const first = chunk === 'week' ? day - ((d.getUTCDay() + 6) % 7)
    : chunk === 'month' ? day - (d.getUTCDate() - 1) : Date.UTC(d.getUTCFullYear(), 0, 1) / 1000 / DAY
  for (let k = first; k < day; k += 1) if (isTradingDay(isoOf(k))) return false
  return true
}

const LISTED = /^(nasdaq|nyse|amex|bats|cboe bzx|iex)/i
const NOT_LISTED = /index|indices|gids/i
/** A plain ticker listed on a US stock exchange (`exchange` as our store spells it). */
export function isUsListed(sym, exchange, securityType) {
  return typeof sym === 'string' && /^[A-Z][A-Z0-9.-]{0,9}$/.test(sym) && !/USD$/.test(sym)
    && typeof exchange === 'string' && LISTED.test(exchange.trim())
    && !NOT_LISTED.test(`${exchange} ${securityType || ''}`)
}

const dateOf = (t) => new Date(nyDayOf(t) * DAY * 1000)
  .toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })

const HEAD = 'This script depends on the bar it starts from, so it is drawn only from the first bar TradingView uses. '
/** The reasons a start is not certain, in the member's words. */
export const TV_START_WHY = Object.freeze({
  timeframe: () => `${HEAD}Which bar that is has not been checked on this timeframe.`,
  exchange: () => `${HEAD}That needs this symbol's exchange, which is not known here yet.`,
  symbol: () => `${HEAD}Which bar that is has been checked only for stocks and funds listed in the US.`,
  view: () => `${HEAD}In replay, on a fixed range of dates or with overnight trading shown, this chart does not hold the bars TradingView counts.`,
  short: ({ from }) => `${HEAD}That bar is older than the history loaded here, which starts on ${dateOf(from)}.`,
  edge: ({ chunk }) => `${HEAD}Here it falls so close to the start of a ${chunk} that two bars are possible.`,
  count: () => `${HEAD}This symbol has too many gaps in its trading for us to be certain which bar that is.`,
})

/**
 * The stamp: `{key, t, proven, rule, chunk, why, held, from, to}`, or null where the question does not arise (a daily,
 * weekly or monthly chart, no bars). `t` is the start bar's time when `proven`; `why` is the member's sentence when not.
 *
 * @param {object} a
 * @param {Array<{t:number}>} a.bars  the bars the engine computes on, oldest first
 * @param {string} a.tf               the chart's timeframe
 * @param {boolean} a.extended        extended hours on
 * @param {string} a.sym
 * @param {string|null} a.exchange    our store's exchange for it (null: not known, or not known yet)
 * @param {string|null} [a.securityType]
 * @param {string|null} [a.listDate]  the symbol's first trading day, `YYYY-MM-DD`
 * @param {boolean} [a.cut]           replay, an exact range or overnight bars: not the bars TradingView counts
 * @param {object|null} [a.prev]      the stamp made before for this series (the latch)
 */
export function tvRunStartStampOf({ bars, tf, extended, sym, exchange, securityType = null, listDate = null, cut = false, prev = null } = {}) {
  const code = String(tf == null ? '' : tf)
  if (!/^\d+$/.test(code) || !Array.isArray(bars) || !bars.length) return null
  const n = bars.length
  const from = secondsOfBar(bars[0])
  const to = secondsOfBar(bars[n - 1])
  const key = `${sym}|${code}|${extended ? 'eth' : 'rth'}`
  const no = (why, chunk = null) => Object.freeze({ key, t: null, proven: false, rule: why, chunk,
    why: TV_START_WHY[why]({ from, chunk }), held: n, from, to })
  const newest = sessionOfDay(nyDayOf(to), extended)
  if (cut || !newest || to < newest.open || to >= newest.end) return no('view')
  if (typeof exchange !== 'string' || !exchange.trim()) return no('exchange')
  if (!isUsListed(sym, exchange, securityType)) return no('symbol')
  // a tick moves no bar's time: the answer (this very object) stands
  if (prev && prev.key === key && prev.proven !== true && !['view', 'exchange', 'symbol'].includes(prev.rule)
      && prev.held === n && prev.from === from && prev.to === to) return prev
  if (prev && prev.key === key && prev.proven === true && indexOfTime(bars, prev.t) >= 0) return prev
  const chunk = TV_CHUNK_BY_TF[code]
  if (!chunk) return no('timeframe')
  const times = new Array(n)
  for (let i = 0; i < n; i += 1) times[i] = secondsOfBar(bars[i])
  const hi = TV_INTRADAY_CAP_BOUNDS[1]
  const startsAtListing = typeof listDate === 'string' && isoOf(nyDayOf(from)) === listDate.trim()
  const doubt = countDoubt(times, code, !!extended, Math.max(0, n - hi))
  if (!Number.isFinite(doubt)) return no('count', chunk)
  const at = tvRunStart(code, times, TZ, { toleranceBars: doubt, startsAtListing })
  if (!at.proven) {
    // without this symbol's gaps the bar would be certain: the gaps are the reason
    const alone = tvRunStart(code, times, TZ, { startsAtListing })
    if (alone.proven) return no('count', chunk)
    if (alone.ambiguous && (startsAtListing || n >= hi)) return no('edge', chunk)
    return no(alone.index === 0 || n < hi ? 'short' : 'count', chunk)
  }
  if (at.rule !== 'whole-history' && !opensItsBlock(times[at.index], chunk, !!extended)) return no('count', chunk)
  return Object.freeze({ key, t: times[at.index], proven: true, rule: at.rule, chunk, why: '', held: n, from, to })
}

// ─── THE LATCH'S STORE ──────────────────────────────────────────────────────────────────────────────────────────────
const KEEP = 200
const _held = new Map()                     // series key -> its last stamp
const STORE = 'uct.tvRunStart.'
const seriesKey = (a) => `${a.sym}|${a.tf}|${a.extended ? 'eth' : 'rth'}`
const today = (nowMs) => isoOf(nyDayOf(nowMs / 1000))

function reloaded(key, nowMs) {
  try {
    const s = JSON.parse(sessionStorage.getItem(STORE + key))
    if (!s || s.day !== today(nowMs) || !Number.isFinite(s.t)) return null
    return Object.freeze({ key, t: s.t, proven: true, rule: String(s.rule), chunk: String(s.chunk), why: '', held: 0, from: 0, to: 0 })
  } catch { return null }
}

function remember(key, { t, rule, chunk }, nowMs) {
  try { sessionStorage.setItem(STORE + key, JSON.stringify({ t, rule, chunk, day: today(nowMs) })) } catch { /* private mode */ }
}

/** `tvRunStartStampOf` for a chart on this page, latched per series (every chart of one series agrees). */
export function tvRunStartFor(args, nowMs = Date.now()) {
  const key = seriesKey(args)
  const stamp = tvRunStartStampOf({ ...args, prev: _held.get(key) || reloaded(key, nowMs) })
  if (!stamp || stamp.rule === 'view') return stamp        // a replay does not forget the chart's own start
  if (_held.get(key) !== stamp) {
    _held.delete(key)
    _held.set(key, stamp)
    if (_held.size > KEEP) _held.delete(_held.keys().next().value)
    if (stamp.proven) remember(key, stamp, nowMs)
  }
  return stamp
}

/** Tests: a new page (`reload: true` keeps what a reload keeps). */
export function __resetTvRunStarts({ reload = false } = {}) {
  _held.clear()
  if (reload) return
  try { for (const k of Object.keys(sessionStorage)) if (k.startsWith(STORE)) sessionStorage.removeItem(STORE + k.slice(STORE.length)) } catch { /* none */ }
}
