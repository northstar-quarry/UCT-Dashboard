// app/src/components/chart/engine/runtime/requestSupply.js
//
// ─── ⭐⭐ RS RATING L5 — THE BARS A RUN'S `request.security` READS, AND WHERE ─────
//
// The per-bar lane already EXECUTES a request (`vm.js` `OP.REQUEST` → `runRequest`:
// the program from the request's entry, over another series). What it never had is
// a supply, and its alignment was its own (strictly BEFORE the chart bar, so a
// same-timeframe other symbol read yesterday). This module is the supply, and it
// owns no rule of its own:
//
//   * WHICH SYMBOL a request names is the host translator's reading
//     (`pine.js::requestTargetOf`, recorded on each request at lowering as
//     `target`), never the run's string;
//   * WHETHER that symbol is served on this chart is the host bind's decision
//     (`otherSymbols.js::resolveOtherSymbols`, the same function every host plot
//     asks, over the same `secondary` cache), so the runtime lane serves exactly the
//     symbols the host lane serves, and refuses the rest with the host's sentence;
//   * WHICH requested bar each chart bar reads, and which chart bars are withheld,
//     is the host evaluator's answer (`interpret.js::requestAlignment`, built on
//     `tfMergeReads` / `tfMergeMask` / `symAlignmentMask`).
//
// ⛔ A RUN CARRIES STATE FROM BAR TO BAR, so a read withheld on one bar can reach
// every later bar. A request withheld anywhere but the newest bar refuses the whole
// run by name; the newest bar alone is withheld by the caller (its outputs `NaN`,
// its drawings not drawn), as the host withholds that bar.

import { isoDay, requestAlignment, tfBucket, barDays, TF_RESAMPLABLE, TF_LADDER, isPineIntradayHtfCode as isIntradayHtfCode, intradayHtfRefusal } from '../ast/interpret.js'
import { resolveOtherSymbols, otherSymbolPending, periodSampleOf, belowChartSeriesOf, withChartNewestDay,
  OWN_DAILY_KEY, SERIES_NEWEST_FORMING, etSessionDayOf, sessionCloseOf, sessionKeyedRowsOf, WITNESS_PERIOD_READS,
  SERIES_PAGE_FILLED, BARS_ASK_MAX, otherSymbolLabel, SERIES_COIN } from '../otherSymbols.js'
import { coinRequest, chartBarSpan } from './coinRequest.js'
import { coinBarsAsk } from '../pineCrypto.js'
import { newestBarIsFormingFrom, newestBarUnconfirmedFrom } from '../ast/pineRuntimeClock.js'
import { isRequestLongPeriod, longPeriodPlaces } from '../requestPeriods.js'
import { isTradingDay, covers } from '../../../../lib/marketClock/sessionCalendar.js'
import { etClockAt } from '../../indicators.js'
import { LOWER_TF_REFUSAL, intrabarPicks, lowerTfSourceOf, resolveLowerTf } from '../lowerTf.js'
import { requestCountOf, CALC_BARS_REQUEST_GUARD } from '../calcBarsWindow.js'
import { overnightTailFrom, overnightSentence, REQUEST_OVERNIGHT_GUARD } from './overnightTail.js'
// ⭐⭐ T4 E2 — a corporate-events read's depth is UCT's record of the family (its own words, its own per-bar code)
import { SERIES_EVENT_RECORD, eventReadOf } from '../pineEvents.js'
// ⭐⭐ T4 B2 — a breadth series' record carries its own per-bar code and words (`pineBreadth.js::recordCode`)
// ⭐⭐ T4 F1b — and a financial read's withheld bars carry their own code (`recordCode` reads
// `interpret.js::beforeRecordCodeOf`; `recordBeforeSentence` / `recordLabel` read a financial record in its own words)
import { recordCode, recordBeforeSentence, recordLabel } from '../pineBreadth.js'
/** `request.<family>` for an event read's ticker (the words a wait names), else the ticker itself. */
const eventFamilyCall = (ticker) => { const r = eventReadOf(ticker); return r ? `request.${r.family}` : String(ticker) }

/** ⭐⭐ (2026-11-19, no carried value) The exchange session strictly before `day` ('YYYY-MM-DD') by the published
 *  calendar, or null where the calendar does not cover it: no guess. */
function prevSessionDay(day) {
  let t = Date.parse(`${day}T00:00:00Z`)
  for (let k = 0; k < 14; k += 1) {
    t -= 86400000
    const d = new Date(t).toISOString().slice(0, 10)
    if (!covers(d)) return null
    if (isTradingDay(d)) return d
  }
  return null
}

export const REQUEST_GUARD = 'runtime:request'

// ─── ⭐⭐ (the e85 live capture, 2026-11-19) — ANOTHER SERIES' NEWEST BARS NOT ARRIVED YET: A WAIT, NOT A REFUSAL ──────
// ⚰️ CAPTURED (patrick-54, engine 85, Fred RS on RDDT 5m in market hours, the runtime worker's own messages): most
// replies were REFUSED. Our SP:SPX 5m series ran 1-2 bars behind the chart's newest (4,653 rows refused, the same
// chart served at 4,655; `/api/bars/SPX?tf=5` a minute later had the bar and no gap): never a hole, only "not arrived
// yet". A withheld bar before the newest refused the whole chart, and with the DEPTH sentence of the first withheld
// bar ("this chart's history reaches X, and the `SPX` bars we hold begin at Y"), which was not the cause.
// THE RULE (coordinator ruling, 2026-11-19):
//   * ⛔ NO VALUE IS CARRIED FORWARD: TradingView's feed is synchronised, so a carried SPX close is a value it never
//     shows, and cutting the run at SPX's last bar would move Fred RS's last-bar labels onto the wrong bar;
//   * a gap STRICTLY AFTER the series' last held bar, at the chart's live tail, makes the run PENDING (`waiting`): it
//     runs again when the series updates (the store's own update moves the run's key, `runtimeColumns.js::
//     requestSupplyKey`; no timer here), and the pane keeps its last served picture meanwhile (`binder.js`);
//   * a lag past `TAIL_LAG_BOUND_INTERVALS` of the chart's bar intervals, measured back from the chart's newest bar
//     (or any lag on a chart whose newest bar is known finished: no live tail there), is REFUSED by name
//     (`REQUEST_LAG_GUARD`), with a sentence that says the newest bars have not arrived;
//   * a gap INSIDE the series' history (a hole) keeps its rule, and a DEPTH gap its `knownFrom`; each refusal names
//     ITS cause, never the first withheld bar's (`tailLag.test.js` holds every class).
/** The guard a request carries when another series' newest bars have not arrived within the wait. */
export const REQUEST_LAG_GUARD = 'runtime:request-lag'
/** How many of the chart's bar intervals another series may lag the chart's newest bar while the run waits. */
export const TAIL_LAG_BOUND_INTERVALS = 2
// ─── ⭐⭐ (e90, the e88 live capture, 2026-11-20) — ANOTHER SERIES' OLDER BARS STILL COMING: A WAIT, NOT A HOLE ─────────
// ⚰️ CAPTURED (Fred RS on RDDT 30m / 5m, engine 88, the runtime worker's own messages; the same reply on e81, e85 and
// e86): while the chart's rows grew (600 → 3,002 on 30m, → 20,008 on 5m), the run was handed SP:SPX's FIRST page, asked
// when the chart held 600 rows and filling that ask: 600 rows beginning MID-SESSION (30m: 09-16 15:00 ET, 5m: 11-10
// 11:30 ET; `/api/bars/SPX?tf=30&bars=600`). The intraday grid lays that session's pre-market rows from the previous
// close (`otherSymbols.js::atOrBeforeGridOf`), so its opening bars, which the page cut off, lay AFTER the series' first
// row and were refused as a hole: "`SPX` has no bar on <09:30>, after its history began". The deeper page (780 / 4,680
// rows, from a session's open) drew them on the next reply.
// THE RULE (coordinator ruling, 2026-11-20):
//   * a bar withheld BEFORE the first row of a page that filled its ask (`SERIES_PAGE_FILLED`), on a chart holding more
//     rows than that ask (so the chart asks deeper on its next render: `useSecondarySources.js::heldSpanFor` rounds its
//     row count up to a deeper rung, below `BARS_ASK_MAX`), is PENDING: the run says the series' bars are still loading
//     (the bind's own loading wait, no `waiting` name: the strip's named wait speaks of NEWEST bars), and runs again when
//     the deeper page moves its key;
//   * a hole AFTER that row (inside the held page) keeps its refusal, as does any gap on a page that did not fill its
//     ask (the store's whole depth: a depth gap keeps its `knownFrom`), or on a chart that asks no deeper.
/** The first row of `series`' held page when a deeper page is coming for a chart of `n` rows, else null (above). */
export function pageEdgeOf(series, n) {
  const page = series && series[SERIES_PAGE_FILLED]
  if (!page || !Number.isInteger(page.asked) || !(n > page.asked) || !(page.asked < BARS_ASK_MAX)) return null
  return page.from
}

/** One bar interval of an intraday chart, in seconds (a D / W / M chart counts its bars instead). */
const INTRADAY_STEP_S = Object.freeze({ 1: 60, 5: 300, 15: 900, 30: 1800, 60: 3600 })

/** ⭐ REQ — the one sentence for a look-ahead read the run does not serve (the door and the bind say it). */
const LOOKAHEAD_UNSERVED = 'a `request.security` looks ahead (`barmerge.lookahead_on`) at a timeframe the run does not '
  + 'read ahead on: look-ahead is served for a weekly or monthly period above the chart’s own, the reading '
  + 'TradingView was captured giving (`vw-request-htf-alignment-spy-1d-2026-10-02`)'

/** The chart's timeframe code as the ladder spells it (`'1D'` → `'D'`). */
function ladderCode(tf) {
  const s = String(tf == null ? '' : tf).trim().toUpperCase()
  if (s === '1D') return 'D'
  if (s === '1W') return 'W'
  if (s === '1M') return 'M'
  return s
}

/** ⭐⭐ HA-OWN (2026-12-11) — THE CHART'S OWN ROWS AS HEIKIN-ASHI BARS, for `request.security(ticker.heikinashi(<this
 *  chart's symbol>), <the chart's own daily timeframe>, x)` (`pine.js::heikinAshiOwnTickerOf`, the run's reader alone).
 *  CAPTURED (`vw-chart-type-tickers-{rddt,spy}-1d-2026-12-11`, #4882: H01-H05 exact on 685 / 685 and 8,526 / 8,526 bars):
 *    haClose = (open + high + low + close) / 4
 *    haOpen  = (previous haOpen + previous haClose) / 2, and on the first bar (open + close) / 2
 *    haHigh  = max(high, haOpen, haClose) · haLow = min(low, haOpen, haClose)
 *  Every other field (the time, the volume) is the bar's own. ⛔ The first row is the first row HELD: a run handed fewer
 *  rows than TradingView loads seeds later, and the difference halves on every bar after it (Pine's own recursion). */
export function heikinAshiRows(rows) {
  const out = new Array(rows.length)
  let prevO = NaN
  let prevC = NaN
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]
    const c = (r.o + r.h + r.l + r.c) / 4
    const o = i === 0 ? (r.o + r.c) / 2 : (prevO + prevC) / 2
    out[i] = { ...r, o, h: Math.max(r.h, o, c), l: Math.min(r.l, o, c), c }
    prevO = o
    prevC = c
  }
  return out
}

/** ⭐⭐ RENKO-OWN (2026-12-11) — the chart's own daily bars as "Traditional" renko bricks of `box`, from the closes alone. CAPTURED:
 *  `vw-chart-type-tickers-{rddt,spy}-1d-2026-12-11` (#4882) R01/R02 (685 and 8,526 bars) and `hist-check-866`, `-868`, `-869`, `-870`:
 *  - the first close stands inside a brick of its own, from the box edge below it to the one above, which is no bar of the series (RDDT
 *    50.44: 50 to 55, so the first bricks are at 60 or at 45; SPY 43.94: 40 to 45, the first at 50);
 *  - an up brick when the close reaches the last brick's top + box, a down brick when it reaches its bottom - box (so a reversal
 *    needs two boxes from the last brick's close); several bricks on one bar;
 *  - ⭐ ENGINE 159: a brick's volume is what traded since the bar of the brick before it, shared evenly by the bricks of its own bar.
 *  - ⭐ ENGINE 159, `request_wicks = true` (`hist-check-866`, 694 of 694 bars): the first brick of a bar reaches as far as the CLOSES since
 *    the brick before it went past that brick's far end: an up brick's low, a down brick's high.
 *  Returns `{ bricks: [{o, h, l, c, v, t}], newest }`, `newest[i]` the newest brick there is on chart bar `i` (-1: none yet). Null when the
 *  first close is a box edge itself, which no capture decides. */
export function renkoBricks(rows, box, wicks = false) {
  const n = rows.length
  const newest = new Int32Array(n).fill(-1)
  const bricks = []
  if (!n) return { bricks, newest }
  const q = rows[0].c / box
  if (Math.abs(q - Math.round(q)) < 1e-9) return null
  // the last brick as grid levels, in boxes
  let o = Math.floor(q)
  let cl = o + 1
  let volume = 0
  let low = Infinity
  let high = -Infinity
  for (let i = 0; i < n; i += 1) {
    const c = rows[i].c
    volume += rows[i].v
    low = Math.min(low, c)
    high = Math.max(high, c)
    const from = bricks.length
    const [under, over] = [Math.min(o, cl) * box, Math.max(o, cl) * box]
    for (;;) {
      const step = cl - o
      if ((c - (cl + step) * box) * step >= 0) { o = cl; cl += step } else if ((c - (o - step) * box) * step <= 0) cl = o - step
      else break
      bricks.push({ t: rows[i].t, o: o * box, h: Math.max(o, cl) * box, l: Math.min(o, cl) * box, c: cl * box, v: NaN })
    }
    const made = bricks.length - from
    if (made) {
      for (let k = from; k < bricks.length; k += 1) bricks[k].v = volume / made
      const first = bricks[from]
      if (wicks && first.c > first.o && low < under) first.l = low
      if (wicks && first.c < first.o && high > over) first.h = high
      volume = 0; low = Infinity; high = -Infinity
    }
    newest[i] = bricks.length - 1
  }
  return { bricks, newest }
}
/** ⭐⭐ ENGINE 159 (`hist-check-867`, `-870`: 3 and 2 lines, 694 of 694 bars) — LINE BREAK: a new line when the close passes the last one's
 *  own close, or turns past the ends of the last `lines` of them, from the last one's open. The first runs from the first close. */
export function lineBreakBars(rows, lines) {
  const newest = new Int32Array(rows.length).fill(-1)
  const bricks = []
  let volume = 0
  for (let i = 0; i < rows.length; i += 1) {
    const c = rows[i].c
    volume += rows[i].v
    let from = null
    if (!bricks.length) from = c !== rows[0].c ? rows[0].c : null
    else {
      const last = bricks[bricks.length - 1]
      const up = last.c > last.o
      const back = bricks.slice(-lines)
      if (up ? c > last.c : c < last.c) from = last.c
      else if (up ? c < Math.min(...back.map((b) => b.l)) : c > Math.max(...back.map((b) => b.h))) from = last.o
    }
    if (from !== null) { bricks.push({ t: rows[i].t, o: from, h: Math.max(from, c), l: Math.min(from, c), c, v: volume }); volume = 0 }
    newest[i] = bricks.length - 1
  }
  return { bricks, newest }
}
/** Which brick each chart bar reads: the one BEFORE the newest, for the newest may still be built (the newest bar of a finished history reads
 *  the newest); with look-ahead the newest one; with `gaps_on` a bar whose brick is the bar before's reads nothing. */
export function brickIndex(newest, { newestShowsLast = false, ahead = false, gapsOn = false } = {}) {
  const n = newest.length
  const out = Int32Array.from(newest, (k, i) => (ahead || (i === n - 1 && newestShowsLast) ? k : Math.max(-1, k - 1)))
  if (gapsOn) for (let i = n - 1; i > 0; i -= 1) if (out[i] === out[i - 1]) out[i] = -1
  return out
}

/** Where a request was written, for a sentence. */
const at = (site) => (site && site.target && Number.isInteger(site.target.line) ? ` (line ${site.target.line})` : '')

/** ⭐⭐⭐ ENGINE 138 — is a clock field answered from these bars' own times? (an intraday bar's is its moment; a day, a week or a
 *  month written as a date reads `na`, and `time` / `time_close` need `requestedBarMoments`) */
const clocked = (target, bars) => target.moments === 'clock' && (!bars.length || etClockAt(bars[0].t) !== null)
/** ⭐⭐ ENGINE 149 — is the newest daily bar held the last one of the newest `code` period (`barstate.isconfirmed` there)? The next
 *  session decides, off the exchange's calendar, or the next day for a series that trades on the days it is closed. null: the
 *  chart is not daily, or that day is not on the calendar. */
const newestClosesPeriod = (rows, code, chartCode) => {
  if (code === null) return true
  const days = barDays(rows)
  let day = days[days.length - 1]
  if (chartCode !== 'D' || !day) return null
  const from = tfBucket(day, code)
  const everyDay = days.some((d) => d && covers(d) && !isTradingDay(d))
  for (let k = 0; k < 10; k += 1) {
    day = new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
    if (!everyDay && !covers(day)) return null
    if (everyDay || isTradingDay(day)) return tfBucket(day, code) !== from
  }
  return null
}
const stateUnknown = (site) => `a \`request.security\`${at(site)} asks whether the bars it reads are finished, and whether the `
  + 'newest one is, is not known on this chart'
const momentsUnknown = (site) => `a \`request.security\`${at(site)} reads the time of the bars it asks for, which is known for days, `
  + 'weeks and months above a daily or intraday chart of a New York symbol only, so nothing is drawn rather than a blank line'

/** The earliest bar time of a supplied series (number or ISO date, whichever the series holds), or null. */
function firstHeldTime(series) {
  if (!Array.isArray(series)) return null
  let first = null
  for (const b of series) {
    const t = b && typeof b === 'object' ? b.t : undefined
    if (t === undefined || t === null) continue
    if (first === null || (typeof t === typeof first && t < first)) first = t
  }
  return first
}

/** ⭐ (e85) The newest bar time of a supplied series AT OR BEFORE `until` (the chart's newest bar: of the kind the series
 *  holds), or null. ⛔ Not its newest row outright: the intraday SP:SPX grid holds the NEXT session's pre-market rows
 *  (the previous close, read before the open, `otherSymbols.js::atOrBeforeGridOf`), which lie after every chart bar and
 *  say nothing about how far its bars have arrived for this chart. */
function lastHeldTime(series, until) {
  if (!Array.isArray(series)) return null
  let last = null
  for (const b of series) {
    const t = b && typeof b === 'object' ? b.t : undefined
    if (t === undefined || t === null || typeof t !== typeof until || t > until) continue
    if (last === null || t > last) last = t
  }
  return last
}

/** ⭐ (e85) How far the chart's newest bar runs past `lastHeld`, in the chart's bar intervals: the time between them
 *  over one interval on an intraday chart (the chart's own clock: a chart with no bar in a slot still counts it), else
 *  the chart bars after it (a D / W / M chart, whose bars are its intervals). */
export function tailLagIntervals(rows, lastHeld, tf) {
  const n = Array.isArray(rows) ? rows.length : 0
  const newest = n ? rows[n - 1] && rows[n - 1].t : undefined
  const step = INTRADAY_STEP_S[ladderCode(tf)]
  if (step && typeof newest === 'number' && typeof lastHeld === 'number') return (newest - lastHeld) / step
  let k = 0
  for (let i = n - 1; i >= 0; i -= 1) {
    const t = rows[i] && rows[i].t
    if (typeof t !== typeof lastHeld || !(t > lastHeld)) break
    k += 1
  }
  return k
}

/** ⭐⭐ (coordinator ruling 2026-11-20) What a run waiting for this symbol's listing date says (`aboveChartRead`). */
export const LISTING_DATE_WAITING = "this script is waiting for this symbol's listing date: this chart starts on the first "
  + 'session of the daily bars it reads, and whether that is the first trading day decides its first bars; it is drawn '
  + 'once the date arrives'

/** ⭐ (e85) What a run waiting for other series' newest bars says (its pending error's message), for the series named. */
/** ⭐⭐ (e91, coordinator ruling 2026-11-20 (2b)) What a run CUT at another series' newest held bar says while its newest
 *  bars have not arrived: the bars up to them are drawn, the rest named, never the whole pane blank. */
export function tailCutSentence(series) {
  const names = [...new Set(series)].map((s) => `\`${s}\``)
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || 'another symbol'
  return `this script reads ${who}, whose newest bars have not arrived yet: it is drawn up to them, and the newest bars `
    + 'are drawn when they arrive'
}
/** Tests: a tail lag waits (within the bound) or refuses (past it) the WHOLE run, as before the cut (the mutants' control). */
let _tailCutOff = false
export function __tailCutOffForTests(off) { _tailCutOff = !!off }
/** Whether the tail cut is switched off (tests only), read by the run's newest-tail cut (`runtimeColumns.js`). */
export function tailCutIsOff() { return _tailCutOff }

export function requestWaitingSentence(series) {
  const names = [...new Set(series)].map((s) => `\`${s}\``)
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || 'another symbol'
  return `this script reads ${who}, whose newest bars have not arrived yet (this chart's newest bar is ahead of `
    + 'the bars we hold of it); it is drawn when they arrive'
}

/** The clause every whole-run request refusal ends with. */
const CARRIES = ' A script drawn bar by bar carries its values forward from bar to bar, so one unknown read '
  + 'reaches every later bar; nothing is drawn rather than a guess'

/** ⭐ (e85) The refusal for a series whose newest bars stayed behind the chart's (`REQUEST_LAG_GUARD`): past the wait on a
 *  live chart, or at all on a chart whose newest bar is finished (`live` false). */
function lagMessage(site, other, lastHeld, rows, live = true) {
  const n = Array.isArray(rows) ? rows.length : 0
  const newest = String(n ? rows[n - 1].t : '')
  return `a \`request.security\`${at(site)} cannot be read on every bar — \`${other}\`'s newest bars have not arrived: `
    + `the bars we hold of it end at ${String(lastHeld)}, `
    + (live ? `and this chart's newest bar, ${newest}, is more than ${TAIL_LAG_BOUND_INTERVALS} of its bar intervals later`
      : `before this chart's finished newest bar, ${newest}`)
    + `, so what the request reads after them is not known.${CARRIES} until they arrive`
}

/** ⭐⭐ RS RATING L8 (4b) — WHY THE CHART'S OWN SYMBOL AT THIS TIMEFRAME IS NOT READ. The
 *  front end records such a request `{own: true, unread: true, code: <the literal>}` where the
 *  host's reader has no reading of it (a daily read on a weekly or an intraday chart): the
 *  symbol is this chart's, the TIMEFRAME is what no lane reads bar by bar. ⚰️ It refused
 *  `interpret:bind-time-text` on `syminfo.tickerid`, blaming the symbol. */
function unreadOwnSentence(target, chartTf, where = '') {
  const on = chartTf ? ` on a \`${chartTf}\` chart` : ''
  // ⭐⭐ U-DAILY (e96, part B) — a daily read of an EXPRESSION above an intraday chart says its own reason (the frontend's
  // `dailyExpressionDeclineOf`: the capability is not admitted, or the expression is outside the served set)
  if (typeof target.unreadWhy === 'string' && target.unreadWhy) {
    return `a \`request.security\`${where} reads this chart's own symbol at the \`${target.code}\` timeframe${on}: `
      + `${target.unreadWhy}, so nothing is drawn bar by bar rather than a guess`
  }
  return `a \`request.security\`${where} reads this chart's own symbol at the \`${target.code}\` timeframe${on}, `
    + 'in a form the host lane does not read either (a timeframe below or beside the chart\'s own, or an argument '
    + 'such as `gaps` it does not honour), so nothing is drawn bar by bar rather than a guess'
}

/** The host bind's decision for ONE other-symbol read: a document holding just that
 *  read, spelled as the script spelled it, decided against this chart's supply.
 *  ⭐ RS RATING L11 — the request's own timeframe rides along (`requestCode`; `below` for a daily
 *  read on a weekly chart), so a witness row is read the way its block witnessed THAT read
 *  (`otherSymbols.js::witnessReadOf`); a daily chart's rows have no block and ignore it. */
function decideOther(target, ctx) {
  const ticker = String(target.ticker).trim().toUpperCase()
  const def = {
    compute: { kind: 'ast', ast: { type: 'sym', value: ticker, args: [{ type: 'num', value: 0 }] } },
    meta: { recurrenceOrigin: 'pine', otherSymbols: [{ ticker, spellings: [target.venue == null ? '?' : target.venue] }] },
  }
  return { ticker, decision: resolveOtherSymbols(def, {
    secondary: ctx && ctx.secondary,
    exchangeOf: ctx && ctx.exchangeOf,
    symbol: ctx && ctx.symbol,
    framed: !!(ctx && ctx.framed),
    tf: ctx && ctx.tf,
    // ⭐ RS RATING L11 PR 2 — the chart's newest bar reads its own period (`newestOwnPeriodOf`)
    chartNewestDay: ctx && ctx.chartNewestDay,
    // ⭐ RS RATING L12 PR 2 (Q-L12-2) — the chart's bars, for a seed's intraday fold (`utcMidnightAtOrAfterOf`)
    chartBars: ctx && ctx.chartBars,
    requestCode: target.code == null ? null : String(target.code),
    ...(target.below === true ? { below: true } : {}),
  }) }
}

/** ⭐⭐ RS RATING L11 (Q-RS7 R2 / R4) — A DAILY READ OF ANOTHER SYMBOL BELOW A WEEKLY CHART (⭐ L13: or a
 *  MONTHLY one, Q-RS-M): the host bind's decision for that read (a witness row whose block names a daily
 *  read, else refused by name), the request's expression run on the HELD daily series (`runBars`: for a
 *  `*-last-row` sample, with the newest row on its next session, `belowChartSeriesOf`), and each chart
 *  period reading the row its block's sample picks (`otherSymbols.js::periodSampleOf`).
 *  @returns {{refusal?: string, pending?: true, runBars?: object[], index?: number[],
 *             withheld?: Float64Array, other?: string}} */
function belowChartRead(target, rows, ctx) {
  const { ticker, decision } = decideOther(target, ctx)
  const hit = (decision.refused || [])[0]
  if (hit) {
    if (otherSymbolPending(hit)) return { pending: true }
    return { refusal: `This indicator reads \`${hit.ticker}\`: ${hit.code} — ${hit.reason}` }
  }
  const series = decision.symbols[ticker]
  const sample = decision.samples ? decision.samples[ticker] : null
  if (!Array.isArray(series) || !sample) {
    return { refusal: `This indicator reads \`${ticker}\` at \`"D"\` below this chart, and no daily read of it `
      + 'is witnessed here, so nothing is drawn bar by bar rather than a guess' }
  }
  const runBars = belowChartSeriesOf(series, sample)
  const { index, withheld } = periodSampleOf(runBars, rows, sample)
  return { runBars, index, withheld, other: ticker }
}

const INTRADAY_CODES = new Set(['1', '5', '15', '30', '60'])

// ─── ⭐ PERF (Fred RS filled chart, coordinator ruling 2026-11-19) — A CHART BAR'S ET SESSION DAY, ONCE ────────────
// `aboveChartRead` needs the ET session day of every chart bar, for each daily read. Fred RS's run half has three, and
// the warm-up curtain runs it twice (B's rows are the same bar OBJECTS: `rows.slice(shift)`), so each bar's day was
// formatted six times (`Intl.DateTimeFormat`, ~0.8 us a bar: ~28 ms a run on 11,520 5m bars). The day is a pure
// function of the bar's `t` (`otherSymbols.js::etSessionDayOf`), so it is kept per bar object, with the `t` it was
// computed from: a bar whose `t` is not that one is computed again. Exact by construction.
const _sessionDays = new WeakMap()
let _sessionDayMemoOff = false
/** Tests: compute every bar's day afresh, as before (the identity rail compares both). */
export function __sessionDayMemoOffForTests(off) { _sessionDayMemoOff = !!off }
/** The ET session day of each of `rows` (`etSessionDayOf`), or null for a bar without a numeric `t`. */
export function sessionDaysOf(rows) {
  const out = new Array(rows.length)
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]
    if (!r || typeof r.t !== 'number') { out[i] = null; continue }
    if (_sessionDayMemoOff) { out[i] = etSessionDayOf(r.t); continue }
    const hit = _sessionDays.get(r)
    if (hit !== undefined && Object.is(hit.t, r.t)) { out[i] = hit.day; continue }
    const day = etSessionDayOf(r.t)
    _sessionDays.set(r, { t: r.t, day })
    out[i] = day
  }
  return out
}

/** ⭐⭐ RS RATING L12 PR 2 (U-DAILY) — A DAILY READ ABOVE AN INTRADAY CHART (`pine.js`: `above`, a bare
 *  open / high / low / close, look-ahead off). The request's expression runs on the symbol's HELD daily rows
 *  (`runBars`) and each chart bar reads one of them (`index`), as TradingView reads them (`l12-is-2026-11-18`):
 *    * ANOTHER SYMBOL (a witness row whose intraday block names `D: session-completed`, SP:SPX): the row its
 *      session had COMPLETED: a bar opening before its session's close the previous session's row, a bar from
 *      the close the session's own (once that row is settled: `SERIES_NEWEST_FORMING`).
 *    * THIS CHART'S OWN SYMBOL (its daily rows under `OWN_DAILY_KEY`, fetched by the chart for a run that reads
 *      them): the previous session's row on every bar of a session except its LAST chart bar, which reads the
 *      session's own (the daily bar closes on the chart's last bar of the day: 5m 19:55 on 95 of 95 days, 60m
 *      19:00 on 656), and the newest bar, which reads the session's own (in progress: the developing day).
 *  A bar whose row is not held is withheld (`withheld`), and the supply's rules below apply.
 *  @returns {{refusal?: string, pending?: true, runBars?: object[], index?: Int32Array, withheld?: Float64Array, other?: string|null}} */
/** 09:30 New York, in minutes of the day. */
const REGULAR_OPEN_MINUTE = 570
function aboveChartRead(target, rows, ctx) {
  const n = Array.isArray(rows) ? rows.length : 0
  let daily = null
  let other = null
  let ownRead = false
  let forming = false
  if (target.ticker) {
    const { ticker, decision } = decideOther(target, ctx)
    const hit = (decision.refused || [])[0]
    if (hit) {
      if (otherSymbolPending(hit)) return { pending: true }
      return { refusal: `This indicator reads \`${hit.ticker}\`: ${hit.code} — ${hit.reason}` }
    }
    daily = decision.symbols[ticker]
    other = ticker
    const sample = decision.samples ? decision.samples[ticker] : null
    if (Array.isArray(daily) && sample === WITNESS_PERIOD_READS.UTC_MIDNIGHT_AT_OR_AFTER) {
      // ⭐⭐ RS RATING L12 PR 2 (Q-L12-2) — a Pine SEED: the bind already landed each row on one of THIS chart's bars
      // (`otherSymbols.js::utcMidnightAtOrAfterOf`, keyed by that bar's `t`); a bar no row landed on reads `na`, a
      // known gap (index -1, nothing withheld), exactly as the seed's daily read does (`same-date-gaps-na`)
      const at = new Map(daily.map((r, j) => [r.t, j]))
      const index = new Int32Array(n).fill(-1)
      for (let i = 0; i < n; i += 1) {
        const j = rows[i] ? at.get(rows[i].t) : undefined
        if (j !== undefined) index[i] = j
      }
      return { runBars: daily, index, withheld: new Float64Array(n), other: ticker }
    }
    if (!Array.isArray(daily) || sample !== WITNESS_PERIOD_READS.SESSION_COMPLETED) {
      return { refusal: `This indicator reads \`${ticker}\` at \`"D"\` above this chart, and no daily read of it `
        + 'is witnessed here, so nothing is drawn bar by bar rather than a guess' }
    }
    forming = daily[SERIES_NEWEST_FORMING] === true
  } else {
    const e = ctx && ctx.secondary && typeof ctx.secondary.get === 'function' ? ctx.secondary.get(OWN_DAILY_KEY) : null
    if (!e) {
      return { refusal: `a \`request.security\` reads this chart's own symbol at the \`D\` timeframe above this \`${ctx && ctx.tf}\` `
        + 'chart, and this run is not handed that symbol\'s daily bars, so nothing is drawn bar by bar rather than a guess' }
    }
    if (e.status !== 'available' || !Array.isArray(e.bars) || !e.bars.length) {
      if (!e.status || e.status === 'loading') return { pending: true }
      return { refusal: `this chart symbol's daily bars, read at \`"D"\` by a \`request.security\`, are not in hand (${e.status})` }
    }
    daily = sessionKeyedRowsOf(e.bars)
    ownRead = true
  }
  // ⭐⭐ U-DAILY (e96, part B) — the previous-day idiom reads each session's own row (`pine.js::dailyExpressionShapeOf`)
  const lookaheadOn = ownRead && target.lookaheadOn === true
  const at = new Map(daily.map((r, j) => [r.t, j]))
  const days = daily.map((r) => r.t)
  // the newest held row's index whose session is strictly before `day` (binary search over ISO days)
  const before = (day) => {
    let lo = 0
    let hi = days.length - 1
    let ans = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (days[mid] < day) { ans = mid; lo = mid + 1 } else hi = mid - 1
    }
    return ans
  }
  const index = new Int32Array(n).fill(-1)
  const withheld = new Float64Array(n)
  const dayOf = sessionDaysOf(rows)
  // ⭐⭐ RS RATING (2026-11-19, the e85 live capture: RDDT 1h refused at 1711040400, the listing day's second bar) — THE
  // OWN SERIES' FIRST SESSION ON A CHART THAT STARTS THERE. When this chart's own first bar is on the first session its
  // own daily rows hold, the symbol has no earlier day: before that session's close a look-ahead-off read has no
  // confirmed day to read, so it is na BY HISTORY (known), not unknown. TradingView's witness (RDDT 60, startsAtBar0)
  // draws Fred RS from that bar. ⛔ Only that session, only for the chart's OWN symbol, only when the chart starts on it,
  // and ONLY when that first held row IS the symbol's FIRST TRADE (`ctx.symbol.firstTradeDate`, the app's
  // `/api/ticker-ipo` answer, final only): a store's first row is not a listing. MEASURED 2026-11-19 (smoke@ GETs):
  // /api/bars/IBM?tf=D serves from 1962-01-02 (IBM listed 1949-01-28) and KO from 1976-12-14; RDDT from 2024-03-21 =
  // its first_trade_date. A series cut short by the asked depth or by the store is unknown before its first row
  // (rsIntradayDaily's "a bar before the held daily rows is unknown"); a missing row inside history still withholds.
  const firstTrade = ctx && ctx.symbol && typeof ctx.symbol.firstTradeDate === 'string' ? ctx.symbol.firstTradeDate : null
  const firstSessionNa = ownRead && firstTrade !== null && days.length > 0 && days[0] === firstTrade
    && dayOf.find(Boolean) === days[0]
  // ⭐⭐ (coordinator ruling 2026-11-20) THE LISTING DATE IN FLIGHT. ⚰️ CAPTURED (ipocold-bgin, production e87): with
  // `/api/ticker-ipo/BGIN` not answered yet, NASDAQ:BGIN 1h's listing-day bar read as a HOLE and the whole chart was
  // refused ("`this symbol's daily bars` has no bar on 1761055200, after its history began"), where the answer, once in,
  // makes it na by history. On the chart that starts on the own daily rows' first session, the date decides it: the run
  // WAITS for it (`ctx.symbol.firstTradeDatePending`, `StockChart` / `useTickerIpo`), never refuses meanwhile. The wait
  // ends with the lookup: a final date settles it as above, no date keeps today's rule.
  if (ownRead && firstTrade === null && ctx && ctx.symbol && ctx.symbol.firstTradeDatePending === true
      && days.length > 0 && dayOf.find(Boolean) === days[0]) {
    return { pending: true, waiting: { series: [], sentence: LISTING_DATE_WAITING } }
  }
  // ⭐⭐ (coordinator, 2026-11-19: NEVER A CARRIED VALUE) — EACH BAR READS THE ROW IT READS, OR NOTHING. `before(d)` is the
  // newest HELD row before `d`: with the previous session's row missing it is an OLDER row, a value TradingView never
  // shows on that bar (`dailyReadNoCarry.test.js`). The row a bar reads is named first, then looked up; a row that is
  // not held is withheld (the supply's rules below name it), never replaced by the one before it.
  //   * ANOTHER SYMBOL (SP:SPX, an exchange-calendar series): the calendar's previous session, or the session's own from
  //     its close; outside the calendar's coverage the session is not known (withheld).
  //   * THE OWN SYMBOL: the latest of the chart's own previous session (the chart is this symbol's sessions: a 24/7
  //     chart keeps its weekends) and, on a chart whose every session is an exchange session, the calendar's previous
  //     session (a chart missing a day still reads the day before). With neither (a 24/7 chart's first session) there is
  //     nothing to check the held row against, and `before(d)` stands. The day's own row on its last bar is that row.
  const onCalendar = dayOf.every((d) => !d || isTradingDay(d))
  const prevOf = new Map()
  const calendarPrev = (d) => {
    if (!prevOf.has(d)) prevOf.set(d, prevSessionDay(d))
    return prevOf.get(d)
  }
  const rowOf = (day) => (day !== null && at.has(day) ? at.get(day) : -1)
  // an exchange session's bars before 09:30 New York (a chart whose sessions are not all the exchange's has no such hour)
  const beforeRegularOpen = (t) => {
    if (!onCalendar || typeof t !== 'number') return false
    const c = etClockAt(t)
    return !!c && (c.h * 60) + c.min < REGULAR_OPEN_MINUTE
  }
  let curDay = null
  let chartPrev = null
  for (let i = 0; i < n; i += 1) {
    const d = dayOf[i]
    if (!d) { withheld[i] = 1; continue }
    if (d !== curDay) { if (curDay !== null) chartPrev = curDay; curDay = d }
    let j = -1
    if (ownRead) {
      const lastOfDay = i === n - 1 || dayOf[i + 1] !== d
      // ⭐⭐ U-DAILY (e96, part B) — the previous-day idiom (`high[1]`, look-ahead on): every bar of a session reads that
      // session's own row, as TradingView's look-ahead read does (the day's own close on every bar,
      // `request-realtime-alignment-spy-5-2026-10-01`), and its `[1]` is the day before
      // ⭐⭐ (2026-12-12) FROM THE FIRST BAR THAT STARTS AT THE REGULAR OPEN. ⚰️ The day was taken to begin with its first bar, so on
      // a chart with extended hours every pre-market bar showed yesterday's levels where TradingView still shows the day
      // before's (66 bars a morning on a 5-minute chart). Captured on 5, 30 and 60 minutes, 2,500 sessions, no exception: the
      // 09:00 bar of a 60-minute chart is still the old day (`vw-daily-on-intraday-spy-*-2026-12-12`).
      if (lookaheadOn && beforeRegularOpen(rows[i].t)) {
        const want = [chartPrev, onCalendar ? calendarPrev(d) : null].filter(Boolean).sort().pop() || null
        j = want === null ? -1 : rowOf(want)
      } else if (lookaheadOn || lastOfDay) {
        j = rowOf(d)
      } else {
        const want = [chartPrev, onCalendar ? calendarPrev(d) : null].filter(Boolean).sort().pop() || null
        j = want === null ? before(d) : rowOf(want)
      }
      if (j < 0 && firstSessionNa && d === days[0]) continue   // na by history, never withheld
    } else {
      const close = isTradingDay(d) ? sessionCloseOf(d) : null
      const fromClose = close !== null && rows[i].t >= close
      if (fromClose && at.has(d) && !(forming && at.get(d) === daily.length - 1)) j = at.get(d)
      else if (fromClose && !at.has(d)) j = -1                // the session's own row is the read, and it is not held
      else j = rowOf(calendarPrev(d))
    }
    if (j < 0) withheld[i] = 1
    else index[i] = j
  }
  // ⭐⭐ (e91, the e88 in-session capture) the first session these daily rows hold: a chart bar at or before it reads a
  // session the rows do not reach (DEPTH, `runtimeRequestSupply`), never a hole in their history
  // `depthEnd`: the first chart bar whose session (as THIS read assigns sessions, `sessionDaysOf`) lies after that one
  let depthEnd = 0
  if (days.length) {
    depthEnd = dayOf.findIndex((d) => !!d && d > days[0])
    if (depthEnd < 0) depthEnd = n
  }
  // ⭐⭐ U-DAILY (e96, part B) — A DAILY EXPRESSION READS `reach` ROWS BEFORE ITS OWN (a 50 day average 49): a bar whose row
  // has fewer held rows before it reads history the rows do not hold, so it is DEPTH too (withheld, the run starting
  // where every read is known), never a short window read as `na`. ⛔ Except on a chart whose own rows start at the
  // symbol's FIRST TRADE (`firstSessionNa`'s fact): there TradingView has no earlier day either, and `na` is the answer.
  const reach = ownRead && Number.isInteger(target.dailyReach) && target.dailyReach > 0 ? target.dailyReach : 0
  const fromListing = ownRead && firstTrade !== null && days.length > 0 && days[0] === firstTrade
  if (reach > 0 && !fromListing) {
    let known = n
    for (let i = 0; i < n; i += 1) {
      if (index[i] >= reach) { known = i; break }
      if (index[i] >= 0) { index[i] = -1; withheld[i] = 1 }
    }
    for (let i = known; i < n; i += 1) if (index[i] >= 0 && index[i] < reach) { index[i] = -1; withheld[i] = 1 }
    depthEnd = Math.max(depthEnd, known)
  }
  return { runBars: daily, index, withheld, other, heldFrom: days.length ? days[0] : null, depthEnd }
}

/** ⭐⭐ RS RATING L5 (d) — WHY A RUN'S REQUESTS CAN NOT BE SERVED ON ANY CHART, decided from
 *  the targets alone (the member door mints before any chart is known), or null. The same
 *  rules `runtimeRequestSupply` applies first: a request the host could not read, a look-ahead
 *  one, a timeframe other than the chart's own or a weekly / monthly merge. Everything else
 *  (is the symbol held, are its bars in hand, is the merge above THIS chart) is the bind's,
 *  per chart, and refuses there by name.
 *  @param {Array<object|null>} targets  `probeRuntimeProgram(...).requestTargets`
 *  @param {number} count                how many requests the run makes */
export function requestTargetsUnservable(targets, count) {
  const list = Array.isArray(targets) ? targets : []
  if (list.length !== count) {
    return `${count} \`request.security\` ${count === 1 ? 'reads' : 'read'} another symbol or timeframe, and which `
      + 'bars they need was not recorded'
  }
  for (const target of list) {
    if (!target) {
      return 'a `request.security` names a symbol or timeframe that cannot be read before the script runs, '
        + 'so which bars it needs is unknown'
    }
    if (target.unread === true) return unreadOwnSentence(target, null)
    if (target.unheld) continue   // (a symbol setting with no bars behind it: blank, and said)
    if (target.list === true) continue   // (a list of intraday bars was admitted when it was built: `lowerTfListRefusal`)
    // ⭐ RS RATING L11 — a daily read of another symbol below a weekly chart is the supply's, per chart
    if (target.below === true && ladderCode(target.code) === 'D' && target.ticker) continue
    // ⭐ RS RATING L12 PR 2 — a daily read above an intraday chart is the supply's, per chart
    if (target.above === true && ladderCode(target.code) === 'D') continue
    const code = target.code == null ? null : ladderCode(target.code)
    // ⭐ REQ (coverage unit, 2026-11-16) — a look-ahead read of a WEEKLY / MONTHLY period is served
    // (`requestAlignment`, `live`). Look-ahead at any other code (the quarter, which the object pass
    // alone reads) keeps its refusal; look-ahead at the chart's own period never reaches here (the
    // host's reader answers `live: false` for it, and the lowering folds it).
    // ⭐⭐ E101 INTRADAY-HTF — a higher intraday timeframe (the door admitted it) is the supply's, per chart
    if (code !== null && isIntradayHtfCode(code)) continue
    if (code !== null && isRequestLongPeriod(code)) continue   // ⭐⭐⭐ engine 138: a long period, per chart
    if (target.live === true && (code === null || !TF_RESAMPLABLE.includes(code))) return LOOKAHEAD_UNSERVED
    if (code !== null && !TF_RESAMPLABLE.includes(code)) {
      return `a \`request.security\` reads the \`${target.code}\` timeframe; the run reads another timeframe only `
        + 'as a weekly or monthly merge, or a 30, 60, 120 or 240 minute one above an intraday chart'
    }
  }
  return null
}

/** The symbol's first trading day as yyyymmdd, where this chart knows it: its own first bar when its history reaches the
 *  listing, else the listing date the app holds. Null: not known. */
function listingDayOf(rows, ctx) {
  const said = ctx && ctx.historyFromListing === true && rows.length ? barDays([rows[0]])[0]
    : ctx && ctx.symbol && typeof ctx.symbol.firstTradeDate === 'string' ? ctx.symbol.firstTradeDate : null
  return said && /^\d{4}-\d{2}-\d{2}$/.test(said) ? Number(said.replaceAll('-', '')) : null
}

/** ⭐⭐⭐ THE INTRADAY BARS INSIDE EACH CHART BAR, for a list request (`request.security_lower_tf`). Every rule is
 *  `lowerTf.js`'s: which bars there are (`intrabarSeries`), which of them each chart bar holds and which chart bars are
 *  UNKNOWN (`intrabarGroups`): from some bar to the newest one, they have not arrived. The run is cut there (`cutAt`).
 *  ⭐⭐⭐ ENGINE 155: before our first intraday bar the lists are empty and a single value is `na`, and the run starts at the chart's first bar
 *  all the same, as TradingView's does where its own intraday history begins (`hist-check-647`).
 *  @returns {{refusal: object}|{pending: true}|{supply: object}} */
/** A day the other symbol did not trade reads its last bar before it, as every other request does; one it did, whose intraday bars we lack, `na`. */
function heldOver(index, lists, rows, days) {
  let last = -1
  return index.map((at, i) => {
    const g = lists[i]
    if (g && g.length) { last = g[g.length - 1]; return at }
    return days.has(isoDay(rows[i].t)) ? -1 : last
  })
}
function listRead(target, rows, ctx, where) {
  const n = rows.length
  if (target.code === null) {
    // the chart's own timeframe: one item, the chart bar's own value (`hist-check-407` f1, f2)
    return { supply: { runBars: rows, lists: Array.from({ length: n }, (_, i) => [i]) } }
  }
  const intraday = ctx && ctx.lowerTf && typeof ctx.lowerTf.get === 'function' ? ctx.lowerTf : null
  // ⭐⭐ ENGINE 155 — another symbol's (`hist-check-657`, `-658`): first whether we hold it and it is the listing the script names, which is
  // every other request's question, then its intraday bars
  let theirs = null
  if (target.ticker) {
    if (ctx && ctx.otherSymbolSupply === false) {
      return { refusal: { guard: REQUEST_GUARD, message: `This indicator reads \`${target.ticker}\`${where}, and this run is not handed another symbol's bars `
        + '(a server run holds only the chart symbol\'s own), so nothing is drawn rather than a blank line' } }
    }
    const { ticker, decision } = decideOther({ ticker: target.ticker, venue: target.venue }, ctx)
    const hit = (decision.refused || [])[0]
    if (hit && otherSymbolPending(hit)) return { pending: true }
    if (hit) return { refusal: { guard: REQUEST_GUARD, message: `This indicator reads ${otherSymbolLabel(hit.ticker)}: ${hit.code} — ${hit.reason}` } }
    theirs = { ticker, days: new Set(decision.symbols[ticker].map((b) => isoDay(b.t))) }
  }
  const held = { get: (k) => (intraday ? intraday.get(theirs ? `${theirs.ticker}@${k}` : k) : undefined) }
  const got = resolveLowerTf({ meta: { lowerTf: [target.code] } }, { tf: ladderCode(ctx && ctx.tf), framed: !!(ctx && ctx.framed),
    lowerTf: held }, { list: !target.pick, extended: target.extended === true, listedOn: theirs ? null : listingDayOf(rows, ctx) })
  const no = got && got.refused[0]
  const what = `\`request.security${target.pick ? '' : '_lower_tf'}\`${where} reads ${theirs ? `\`${theirs.ticker}\`'s` : "this symbol's"} \`${target.code}\`-minute bars`
  if (!got || no) {
    const e = held.get(`code:${target.code}`) || held.get(lowerTfSourceOf(target.code))
    if (no && no.refusal === LOWER_TF_REFUSAL.NO_BARS && e && e.status === 'loading') return { pending: true }
    return { refusal: { guard: no ? no.refusal : LOWER_TF_REFUSAL.NO_BARS, message: `${what}: ${no ? no.reason : 'they are not in hand'}` } }
  }
  const { bars, closes, groups } = got.supply[target.code]
  const lists = groups(rows)
  if (!lists.some((g) => g && g.length)) {
    return { refusal: { guard: LOWER_TF_REFUSAL.NO_BARS, message: `${what}, and the ones we hold do not cover any bar of this chart`
      + ', so nothing is drawn rather than a guess' } }
  }
  let end = n
  while (!lists[end - 1]) end -= 1
  if (end < n) {
    // (one bar: the one still forming, or whose last intraday bar has not arrived. More than one: we are behind)
    const soon = n - end === 1 && !(ctx && ctx.newestBarIsForming === false)
    return { refusal: { guard: soon ? REQUEST_GUARD : LOWER_TF_REFUSAL.NO_BARS, cutAt: end, series: [`${target.code}-minute bars`], tailWait: true, tailPending: soon,
      message: `${what}, and the ones we hold do not reach the bars of this chart from ${String(rows[end].t)} on, so those are not drawn` } }
  }
  const moments = target.moments === undefined ? null
    : { open: Float64Array.from(bars, (b) => b.t * 1000), close: Float64Array.from(closes, (t) => t * 1000) }
  // ⭐⭐ ENGINE 153 — one value of them, not the list (`request.security` below the chart): lined up with the chart as any other request's
  return { supply: { runBars: bars, inside: true, ...(target.pick ? { index: theirs ? heldOver(intrabarPicks(lists, bars, target.pick === 'first'), lists, rows, theirs.days) : intrabarPicks(lists, bars, target.pick === 'first') } : { lists }), ...(moments ? { moments } : {}) } }
}

/**
 * The per-site supply for a program's requests over these chart bars.
 *
 * @param {object[]} requests  `program.requests` (each `{timeframe, entry, results, target}`)
 * @param {object[]} rows      the chart's bars
 * @param {object}   ctx       `{tf, symbol, secondary, exchangeOf, framed, newestBarIsForming,
 *                              historyFromListing}`
 * @returns {{supply: object[]|null, refusal: {guard, message}|null, pending: boolean,
 *            newestWithheld: boolean, newestWithheldSites: number[], codes: string[], sentences: string[],
 *            waiting: {series: string[], sentence: string}|null,
 *            newestTail: {site: number, series: string, within: boolean, message: string|null}[]}}
 *   ⭐ (e85) `waiting`: set with `pending` when the run waits for other series' newest bars (a live-tail lag within
 *   `TAIL_LAG_BOUND_INTERVALS`); `newestTail`: each newest-withheld site whose newest bar lies after its series' last
 *   held bar (the run, which knows what that bar's withholding reaches, decides whether it waits).
 */
export function runtimeRequestSupply(requests, rows, ctx = {}) {
  const w = ctx && ctx.calcBarsOf
  if (!w || !rows.length) return supplyOver(requests, rows, ctx, 0)
  // ⭐⭐ ENGINE 155 — a script on its last bars only (`calcBarsWindow.js`): its requests are lined up with the whole chart, then each
  // keeps the last bars its count gives it. (Bars inside the day reach as far back as we hold them, as in any other script; only a count of
  // them, `bar_index`, needs the first.)
  const cut = Math.max(0, w.rows.findIndex((b) => b.t === rows[0].t))
  const out = supplyOver(requests, w.rows.slice(0, cut + rows.length), { ...ctx, historyFromListing: w.listing }, cut)
  if (out.refusal) {
    for (const k of ['knownFrom', 'cutAt']) if (Number.isInteger(out.refusal[k])) out.refusal[k] = Math.max(0, out.refusal[k] - cut)
    return out
  }
  if (!out.supply) return out
  const newest = isoDay(rows[rows.length - 1].t)
  for (let s = 0; s < out.supply.length; s += 1) {
    const [from, target] = [out.supply[s], requests[s].target]
    const code = target.code == null ? null : ladderCode(target.code)
    const count = requestCountOf(w.count, code, ladderCode(ctx.tf))
    // (counted back from the chart's newest bar: another symbol's bars may be held to a later day than this chart's,
    // `vw-cbc-security-rddt-1d-2026-11-15` S05)
    let end = from.runBars.length
    while (end > 0 && isoDay(from.runBars[end - 1].t) > newest) end -= 1
    const drop = count === null ? 0 : end - count
    if (count === null || (drop <= 0 && !w.listing && (from.inside !== true || target.fromListing === true))) {
      out.supply = null
      out.refusal = { guard: CALC_BARS_REQUEST_GUARD, message: `a request${at(requests[s])} reads the \`${target.code}\` timeframe in a script computed on its last `
        + `${w.count} bars only (\`calc_bars_count\`), and ${count === null ? 'how many of its bars TradingView reads then is not known' : 'our bars do not reach the first of those it reads then'}, `
        + 'so nothing is drawn rather than a guess' }
      return out
    }
    const keep = Math.max(0, drop)
    out.supply[s] = { ...from, runBars: from.runBars.slice(keep, end),
      ...(from.index ? { index: Int32Array.from(from.index.slice(cut), (j) => (j >= keep ? j - keep : -1)) } : {}),
      ...(from.lists ? { lists: from.lists.slice(cut).map((l) => (l === null ? null : l.filter((j) => j >= keep).map((j) => j - keep))) } : {}),
      ...(from.moments ? { moments: { open: from.moments.open.slice(keep, end), close: from.moments.close.slice(keep, end) } } : {}) }
  }
  return out
}

/** The bars of `rows` before `since` are only lined up with: nothing the run reads (above). */
/** ⭐⭐⭐ (2026-12-27) A READ OF A COIN (`pineCrypto.js`), placed by when the coin's bars and the chart's open and close (`coinRequest.js`).
 *  `{runBars, index, moments}`, or `{pending}`, `{refusal, knownFrom?}` (`@` where the line goes), `{tail}` (the run is cut at the first bar whose
 *  coin bar has not arrived: `cutAt`). */
function coinRead(target, rows, ctx, chartCode) {
  if (ctx && ctx.otherSymbolSupply === false) {
    return { refusal: `This indicator reads \`${target.ticker}\`@, and this run is not handed another `
      + 'symbol\'s bars (a server run holds only the chart symbol\'s own), so nothing is drawn rather than a blank line' }
  }
  const { ticker, decision } = decideOther(target, ctx)
  const hit = (decision.refused || [])[0]
  if (hit) return otherSymbolPending(hit) ? { pending: true } : { refusal: `This indicator reads ${otherSymbolLabel(hit.ticker)}: ${hit.code} — ${hit.reason}` }
  if (target.gapsOn === true) {
    return { refusal: `a \`request.security\`@ reads the coin \`${ticker}\` with gaps, which is not measured, so nothing is drawn rather than a guess` }
  }
  const bars = decision.symbols[ticker]
  const { asked, coinChart } = bars[SERIES_COIN]
  const code = target.code === null ? chartCode : String(target.code)
  const n = rows.length
  const forming = newestBarIsFormingFrom(ctx) === true
  const read = coinRequest(bars, rows.map((b) => chartBarSpan(b.t, chartCode, coinChart)), { code, ahead: target.live === true || target.ahead === true, forming })
  // (a page that filled its ask: the coin's older bars are not held. One that did not begins with the coin's first, and before it there is no price)
  if (asked !== null && read.early > 0) {
    if (coinBarsAsk(ticker.replace(/USD[TC]$/, 'USD'), chartCode, n) > asked && asked < BARS_ASK_MAX) return { pending: true }
    return { refusal: `a \`request.security\`@ cannot be read on every bar — the \`${ticker}\` bars we hold begin after this chart does, so what `
      + `the request reads before them is not known (a shorter chart history draws it).${CARRIES}`, knownFrom: read.early }
  }
  if (read.stale >= 0) {
    return { tail: { guard: REQUEST_GUARD, message: tailCutSentence([ticker]), cutAt: read.stale, series: [ticker], tailWait: true, tailPending: true } }
  }
  return read
}
function supplyOver(requests, rows, ctx, since) {
  ctx = withChartNewestDay(ctx, rows)   // ⭐ RS RATING L11 PR 2: the bind reads no bars
  const out = { supply: null, refusal: null, pending: false, newestWithheld: false, newestWithheldSites: [], codes: [],
    sentences: [], waiting: null, newestTail: [] }
  const sites = Array.isArray(requests) ? requests : []
  if (!sites.length) return out
  const n = Array.isArray(rows) ? rows.length : 0
  const chartCode = ladderCode(ctx && ctx.tf)
  const supply = []
  // ⭐⭐ (e85) the series whose newest bars a site waits for (a live-tail lag within the bound, below). ⛔ A wait never
  // hides a later site's refusal: every site is read, and the run waits only when none refuses.
  const waits = []
  // ⭐⭐ ENGINE 149 — what the newest requested bar is (`vm.js::runRequest`): in real time while the chart's newest bar forms, and
  // confirmed once that bar is and it closes the requested period. null: whether the chart's bar is finished is not known.
  const stateOf = (closes) => {
    const forming = newestBarIsFormingFrom(ctx)
    return forming === null ? null : { realtime: forming, unconfirmed: forming || !closes || newestBarUnconfirmedFrom(ctx) }
  }
  // ⭐⭐ (e90) whether a site waits for another series' OLDER bars (a deeper page coming, `pageEdgeOf`): the same rule
  let olderWait = false
  // ⭐ `knownFrom` (a DEPTH gap only, below): the first chart bar from which every read of this site is known
  const refuse = (message, knownFrom) => {
    out.refusal = { guard: REQUEST_GUARD, message, ...(Number.isInteger(knownFrom) && knownFrom > 0 ? { knownFrom } : {}) }
    return out
  }
  for (let s = 0; s < sites.length; s += 1) {
    const site = sites[s]
    const target = site && site.target
    // ⛔ The host's reader could not settle this request (a computed symbol or timeframe,
    // a symbol argument that reaches a slot the host cannot see): nothing to fetch.
    if (!target) {
      return refuse(`a \`request.security\`${at(site)} names a symbol or timeframe that cannot be read before `
        + 'the script runs, so which bars it needs is unknown and nothing is drawn rather than a blank line')
    }
    // ⭐ RS RATING L8 (4b) — the chart's own symbol at a timeframe the host does not read
    if (target.unread === true) return refuse(unreadOwnSentence(target, ctx && ctx.tf, at(site)))
    if (target.list === true) {
      const read = listRead(target, rows, ctx, at(site))
      if (read.pending) { out.pending = true; return out }
      if (read.refusal) { out.refusal = read.refusal; return out }
      if (target.barState && stateOf(true) === null) return refuse(stateUnknown(site))
      if (target.code !== null) { supply.push({ ...read.supply, ...(target.barState ? { state: stateOf(true) } : {}) }); continue }
      // (its own timeframe: what the chart's own bars can say of themselves is every other request's question, below)
      if (target.fromListing === true && !(ctx && (ctx.historyFromListing === true || ctx.calcBarsOf))) {
        return refuse(`a \`request.security_lower_tf\`${at(site)} counts its bars from the first bar of the symbol's history (\`bar_index\`), `
          + 'and this chart\'s history does not reach it')
      }
      const own = target.moments ? requestAlignment({ chartBars: rows, srcBars: rows, code: null, other: null, live: false, moments: chartCode === 'D',
        opts: { tf: ctx && ctx.tf } }).moments : null
      if (target.moments && !own) return refuse(momentsUnknown(site))
      supply.push({ ...read.supply, ...(own ? { moments: own } : {}), ...(target.barState ? { state: stateOf(true) } : {}) })
      continue
    }
    // ⭐⭐⭐ (2026-12-27) a symbol setting that names a symbol we hold no bars of: a series with none, `na` on every bar
    if (target.unheld) {
      const none = { t: 0, o: NaN, h: NaN, l: NaN, c: NaN, v: NaN }
      supply.push({ runBars: [none], index: new Int32Array(rows.length).fill(-1), ...(target.moments ? { moments: { open: [0], close: [0] } } : {}),
        ...(target.barState ? { state: stateOf(false) || { realtime: false, unconfirmed: false } } : {}) })
      continue
    }
    if (target.coin === true) {
      const read = coinRead(target, rows, ctx, chartCode)
      if (read.pending) { out.pending = true; return out }
      if (read.tail) { out.refusal = read.tail; return out }
      if (read.refusal) return refuse(`${read.refusal.replace('@', at(site))}`, read.knownFrom)
      if (target.barState && stateOf(false) === null) return refuse(stateUnknown(site))
      supply.push({ runBars: read.runBars, index: read.index, ...(target.moments ? { moments: read.moments } : {}),
        ...(target.barState ? { state: stateOf(false) } : {}) })
      continue
    }
    // ⭐⭐ RS RATING L11 (Q-RS7) — a daily read of ANOTHER symbol below a weekly chart (`pine.js::
    // dailyOnWeeklyTargetOf`): held and sampled per week (`belowChartRead`), withheld by the rules below
    let aligned = null
    let other = null
    let srcBars = rows
    const sink = new Map()
    if (target.below === true) {
      if (ctx && ctx.otherSymbolSupply === false) {
        return refuse(`This indicator reads \`${target.ticker}\`${at(site)}, and this run is not handed another `
          + 'symbol\'s bars (a server run holds only the chart symbol\'s own), so nothing is drawn rather than a blank line')
      }
      if (!['W', 'M'].includes(ladderCode(ctx && ctx.tf)) || ladderCode(target.code) !== 'D' || !target.ticker) {
        return refuse(`a \`request.security\`${at(site)} reads the \`${target.code}\` timeframe on a \`${ctx && ctx.tf}\` `
          + 'chart, and a read below the chart is served only as a daily read on a weekly or monthly chart, so nothing is drawn bar by bar')
      }
      const read = belowChartRead(target, rows, ctx)
      if (read.pending) { out.pending = true; return out }
      if (read.refusal) return refuse(read.refusal)
      aligned = { runBars: read.runBars, index: read.index, withheld: read.withheld }
      other = read.other
    } else if (target.above === true) {
      // ⭐⭐ RS RATING L12 PR 2 (U-DAILY) — a daily read ABOVE an intraday chart (`aboveChartRead`)
      if (target.ticker && ctx && ctx.otherSymbolSupply === false) {
        return refuse(`This indicator reads \`${target.ticker}\`${at(site)}, and this run is not handed another `
          + 'symbol\'s bars (a server run holds only the chart symbol\'s own), so nothing is drawn rather than a blank line')
      }
      if (!INTRADAY_CODES.has(chartCode) || ladderCode(target.code) !== 'D') {
        return refuse(`a \`request.security\`${at(site)} reads the \`${target.code}\` timeframe on a \`${ctx && ctx.tf}\` `
          + 'chart, and a daily read above the chart is served only on a 1, 5, 15, 30 or 60 minute chart, so nothing is drawn bar by bar')
      }
      const read = aboveChartRead(target, rows, ctx)
      if (read.pending) {
        out.pending = true
        // ⭐⭐ (2026-11-20) a wait that names what it waits for (the listing date) says so
        if (read.waiting) out.waiting = read.waiting
        return out
      }
      if (read.refusal) return refuse(read.refusal)
      aligned = { runBars: read.runBars, index: read.index, withheld: read.withheld, heldFrom: read.heldFrom,
        depthEnd: read.depthEnd }
      other = read.other || 'this symbol\'s daily bars'
    }
    const code = aligned ? null : (target.code == null ? null : ladderCode(target.code))
    // ⭐⭐ REQ (coverage unit, 2026-11-16) — LOOK-AHEAD ON IS SERVED FOR A WEEKLY / MONTHLY PERIOD, by the
    // pick the host's `tf_live` column makes (`interpret.js::tfLiveReads`: the period the bar is INSIDE),
    // witnessed bar for bar on `vw-request-htf-alignment-spy-1d-2026-10-02` (A01 / A04 / A06). ⚰️ It was
    // refused whatever the code ("the realtime half of that alignment is not measured yet") while the host
    // lane drew the same request as a column. Any other look-ahead read keeps the refusal, by name.
    // ⭐⭐ E101 INTRADAY-HTF — A HIGHER INTRADAY TIMEFRAME, look-ahead off or on, above THIS chart: the host's one decision
    // (`interpret.js::intradayHtfRefusal`), then the host's own alignment below (`requestAlignment`: `periodStamps`)
    const intradayHtf = code !== null && isIntradayHtfCode(code)
    if (intradayHtf) {
      const why = intradayHtfRefusal(code, ctx && ctx.tf)
      if (why) {
        return refuse(`a \`request.security\`${at(site)} reads the \`${target.code}\` timeframe on a \`${ctx && ctx.tf}\` `
          + `chart: ${why}, so nothing is drawn bar by bar`)
      }
    }
    // ⭐⭐⭐ ENGINE 138 — A LONG PERIOD (`requestPeriods.js`: 4, 5 and 10 sessions, a fortnight, a quarter, a half, a year) of a
    // DAILY chart, look-ahead off or on, whose every day is a session of the calendar those periods are counted in
    const long = chartCode === 'D' && code !== null && isRequestLongPeriod(code)
    if (!intradayHtf && !long && target.live === true && (code === null || !TF_RESAMPLABLE.includes(code))) {
      return refuse(`a \`request.security\`${at(site)} ${LOOKAHEAD_UNSERVED.slice('a `request.security` '.length)}, `
        + 'so nothing is drawn bar by bar')
    }
    if (code !== null && !intradayHtf && !long) {
      // ⭐ ONLY THE MERGE THE HOST SERVES: a weekly or monthly read ABOVE the chart's own
      // timeframe (`TF_RESAMPLABLE`, the host `tf_merge` codes).
      const above = TF_LADDER.indexOf(code) > TF_LADDER.indexOf(chartCode) && TF_LADDER.indexOf(chartCode) >= 0
      if (!TF_RESAMPLABLE.includes(code) || !above) {
        return refuse(`a \`request.security\`${at(site)} reads the \`${target.code}\` timeframe on a \`${ctx && ctx.tf}\` `
          + 'chart; the run reads another timeframe only as a weekly or monthly merge above the chart\'s own, '
          + 'the one the host lane draws (or a 30, 60, 120 or 240 minute one above an intraday chart), so nothing is '
          + 'drawn bar by bar')
      }
    }
    if (aligned) {
      // ⭐ RS RATING L11 — read above (`belowChartRead`)
    } else if (target.ticker) {
      // ⭐ RS RATING L5 — A LANE THAT IS NEVER HANDED ANOTHER SYMBOL'S BARS (the server
      // service, `job.mjs::DECLARED_DIFFERENCES.ctxServerOnly`) refuses by name BEFORE the bind
      // is asked: the bind decides from the chart's other-symbol cache, which a server run never
      // has, so its answer there ("not a listing our bar store holds", "still loading") would be
      // false. ⚰️ The deploy gate's hostile corpus caught `NASDAQ:MSFT` refused as not held.
      if (ctx && ctx.otherSymbolSupply === false) {
        return refuse(`This indicator reads \`${target.ticker}\`${at(site)}, and this run is not handed another `
          + 'symbol\'s bars (a server run holds only the chart symbol\'s own), so nothing is drawn rather than a blank line')
      }
      const { ticker, decision } = decideOther(target, ctx)
      const hit = (decision.refused || [])[0]
      if (hit) {
        if (otherSymbolPending(hit)) {
          out.pending = true
          // ⭐⭐ T4 E2 — an event read waits for the events door, and says so in its own words (never "another symbol")
          if (hit.event === true) out.waiting = { series: [eventFamilyCall(hit.ticker)], sentence: hit.reason }
          return out
        }
        return refuse(`This indicator reads ${otherSymbolLabel(hit.ticker)}: ${hit.code} — ${hit.reason}`)
      }
      srcBars = decision.symbols[ticker]
      other = ticker
    } else if (target.chartType === 'heikinashi' && code !== null) {
      // ⭐⭐ (engine 152) — the chart's own Heikin-Ashi bars of a longer period: made below from the periods themselves. ⛔ The first
      // is the seed of every later one, and half of what it lacks is still there a period on: only a chart that reaches it.
      if (!(ctx && ctx.historyFromListing === true)) {
        return refuse(`a \`request.security\`${at(site)} reads Heikin-Ashi bars of the \`${target.code}\` timeframe, each made from the one `
          + 'before it back to the first of the symbol\'s history, and this chart\'s history does not reach it')
      }
    } else if (code === null && target.chartType) {
      // ⭐⭐ HA-OWN — the chart's own bars as Heikin-Ashi bars, bar for bar (`heikinAshiRows`). Which chart it is read on
      // is the reader's one decision (`pine.js::requestTargetOf`: a daily chart only); a chart type this supply does not
      // build is refused by name, never read as the chart's own bars.
      if (target.chartType === 'renko' || target.chartType === 'linebreak') {
        const asBricks = target.chartType === 'renko' ? 'renko bricks' : 'line break bars'
        const style = target.chartParam && target.chartParam.style
        if (target.chartType === 'renko' && style !== 'Traditional') {
          return refuse(`a \`request.security\`${at(site)} reads this chart's own symbol as \`${String(style)}\` renko bricks. `
            + (style === 'ATR'
              ? 'TradingView sizes an "ATR" renko with ONE whole-number box per request, and no capture shows how that box '
                + 'is derived, so nothing is drawn rather than a guessed grid'
              : 'Only the "Traditional" style is captured, so nothing is drawn bar by bar'))
        }
        // they are made from the FIRST bar of the history on: a chart that does not reach the listing has other ones
        if (!(ctx && ctx.historyFromListing === true)) {
          return refuse(`a \`request.security\`${at(site)} reads ${asBricks}, which are built from the first bar of the `
            + 'symbol\'s history, and this chart\'s history does not reach the listing, so the bricks are not known')
        }
        if (target.moments || target.barState) {
          return refuse(`a \`request.security\`${at(site)} asks when ${asBricks} open and close, which is not measured`)
        }
        const finished = !!(ctx && ctx.newestBarIsForming === false)
        const built = target.chartType === 'renko' ? renkoBricks(rows, target.chartParam.box, target.chartParam.wicks === true) : lineBreakBars(rows, target.chartParam.lines)
        if (!built) {
          return refuse(`a \`request.security\`${at(site)} reads renko bricks, and the first close of the history is an edge `
            + 'of the box itself, which no capture decides, so nothing is drawn')
        }
        supply.push({ runBars: built.bricks, index: brickIndex(built.newest, { newestShowsLast: finished, ahead: target.ahead === true, gapsOn: target.gapsOn === true }) })
        if (!finished && n) {
          // ⛔ the newest bar of a history still forming: which brick it shows is not captured (the capture is a finished day)
          out.newestWithheld = true
          out.newestWithheldSites.push(s)
          if (!out.codes.includes(REQUEST_GUARD)) {
            out.codes.push(REQUEST_GUARD)
            out.sentences.push(`which of the ${asBricks} the newest bar shows while it is still forming is not known, so that `
              + "bar's values and drawings are withheld")
          }
        }
        continue
      }
      if (target.chartType !== 'heikinashi') {
        return refuse(`a \`request.security\`${at(site)} reads this chart's own symbol as \`${target.chartType}\` bars, `
          + 'which the run does not build, so nothing is drawn bar by bar')
      }
      if (target.moments && !clocked(target, rows)) return refuse(momentsUnknown(site))
      supply.push({ runBars: heikinAshiRows(rows), index: Int32Array.from({ length: n }, (_, i) => i) })
      continue
    } else if (code === null) {
      // the chart's own bars at the chart's own period: the identity (the lowering folds it)
      if (target.barState && stateOf(true) === null) return refuse(stateUnknown(site))
      // (engine 155: asked for inside another request, whose bars it is lined up with by when each opens and closes)
      const own = target.moments ? requestAlignment({ chartBars: rows, srcBars: rows, code: null, other: null, live: false, moments: chartCode === 'D',
        opts: { tf: ctx && ctx.tf } }).moments : null
      if (target.moments && !own && !clocked(target, rows)) return refuse(momentsUnknown(site))
      supply.push({ runBars: rows, index: Int32Array.from({ length: n }, (_, i) => i), ...(own ? { moments: own } : {}), ...(target.barState ? { state: stateOf(true) } : {}) })
      continue
    }
    if (long && !longPeriodPlaces(barDays(srcBars), code)) {
      return refuse(`a \`request.security\`${at(site)} reads the \`${target.code}\` timeframe, whose bars are counted in `
        + 'the sessions of the New York exchanges, and these bars hold a day they are closed, so which of them it groups is not known')
    }
    // ⭐⭐ ENGINE 135 — `bar_index` inside the request: a count from the symbol's first bar, which only a chart that reaches it holds
    if (target.fromListing === true && !(ctx && (ctx.historyFromListing === true || ctx.calcBarsOf))) {
      return refuse(`a \`request.security\`${at(site)} counts its bars from the first bar of the symbol's history (\`bar_index\`), `
        + 'and this chart\'s history does not reach it')
    }
    if (!aligned) {
      aligned = requestAlignment({
        chartBars: rows, srcBars, code, other, live: target.live === true, gapsOn: target.gapsOn === true,
        // (measured for a day, a week, a month and the long periods; on a weekly or monthly chart nothing says it)
        moments: !!target.moments && (code === null || long ? chartCode === 'D'
          : TF_RESAMPLABLE.includes(code) && (chartCode === 'D' || INTRADAY_CODES.has(chartCode))),
        opts: {
          tf: ctx && ctx.tf,
          newestBarIsForming: ctx ? ctx.newestBarIsForming : undefined,
          historyFromListing: !!(ctx && ctx.historyFromListing === true),
          curtained: !!(ctx && ctx.curtained === true),
          chartClockSink: sink,
        },
      })
    }
    if (target.moments && !aligned.moments && !clocked(target, aligned.runBars)) return refuse(momentsUnknown(site))
    const closes = target.barState ? newestClosesPeriod(srcBars, code, chartCode) : null
    if (target.barState && (closes === null || stateOf(closes) === null)) return refuse(stateUnknown(site))
    const named = [...sink.entries()]
    // ⭐⭐ (e85) WHERE EACH WITHHELD BAR LIES AGAINST THE SERIES AS HELD — before its first row (a DEPTH gap), after its
    // last (the chart's live TAIL: not arrived yet), or between them (a HOLE). Asked only of another symbol's series
    // (`srcBars`), and only where no chart-clock rule named the bar (`named`): those keep their own sentences.
    // ⭐⭐ (e91, the e88 in-session capture) — A DAILY READ ABOVE AN INTRADAY CHART HAS A FIRST SESSION TOO. ⚰️ CAPTURED
    // (Fred RS on RDDT 5m regular hours, production engine 88, 14:46Z, the worker's own replies): the chart's 18,749 rows
    // began 2025-10-21 09:30 ET, RDDT's own daily rows were held from 2025-10-30 (267 rows: sized at 78 bars a session,
    // RDDT averages ~69), and `srcBars` is the chart's own rows for an above read, so no first-held time was known and every
    // withheld bar was a "hole": the whole run refused ("`this symbol's daily bars` has no bar on 1761053400, after its
    // history began") and the 5m pane stayed blank all session. A bar whose session is at or before the held rows' first
    // session reads a session they do not reach: DEPTH (`knownFrom`: the run starts where every read is known), as another
    // series' intraday depth is. A row missing INSIDE the held sessions keeps the hole's refusal.
    const aboveFrom = aligned && typeof aligned.heldFrom === 'string' ? aligned.heldFrom : null
    const aboveDepthEnd = aboveFrom !== null && Number.isInteger(aligned.depthEnd) ? aligned.depthEnd : -1
    const firstHeld = srcBars !== rows ? firstHeldTime(srcBars) : aboveFrom
    const lastHeld = srcBars !== rows && !named.length && n ? lastHeldTime(srcBars, rows[n - 1] && rows[n - 1].t) : null
    // ⭐ (e85) the chart's LIVE tail: its newest bar is forming, or not known to be finished. A gap after the series' last
    // bar on a chart whose newest bar is finished is no wait: it is refused by name, and runs again on the series' update
    const live = !(ctx && ctx.newestBarIsForming === false)
    // ⭐⭐ (e90) the first row of a page a deeper page will extend (`pageEdgeOf`): what lies before it is still coming
    const edge = srcBars !== rows ? pageEdgeOf(srcBars, n) : null
    const placeOf = (i) => {
      const t = rows[i] && rows[i].t
      // (an above read's own rows: its depth class; `edge` is another series' page and never set for one)
      if (aboveDepthEnd >= 0) return i < aboveDepthEnd ? 'depth' : 'hole'
      if (edge !== null && typeof t === typeof edge && t < edge) return 'older'
      if (firstHeld !== null && typeof t === typeof firstHeld && t < firstHeld) return 'depth'
      if (lastHeld !== null && typeof t === typeof lastHeld && t > lastHeld) return 'tail'
      return 'hole'
    }
    // ⭐⭐ (coordinator ruling 2026-11-20) THE OVERNIGHT TAIL (`overnightTail.js`): every chart bar past this series' last
    // held bar is an overnight bar (outside 04:00-20:00 ET, or a closed day). Not a lag (those bars never arrive) and not
    // a whole-run refusal: the run is CUT at the first of them (`cutAt`, `runtimeColumns.js::computeRuntimeColumns`)
    // and they are withheld by name. ⛔ A tail holding ANY bar inside 04:00-20:00 keeps the wait / lag rule below.
    if (INTRADAY_CODES.has(chartCode) && typeof lastHeld === 'number') {
      const cutAt = overnightTailFrom(rows, lastHeld)
      if (cutAt > 0) {
        out.refusal = { guard: REQUEST_OVERNIGHT_GUARD, message: overnightSentence([other]), cutAt, series: [other] }
        return out
      }
    }
    let early = -1
    for (let i = since; i < n - 1; i += 1) if (aligned.withheld[i]) { early = i; break }
    if (early >= 0) {
      out.codes.push(...sink.keys())
      if (named.length) {
        return refuse(`a \`request.security\`${at(site)} cannot be read on every bar — `
          + `${named.map(([c, text]) => `${c}: ${text}`).join(' ')}${CARRIES}`)
      }
      // ⭐ WHICH UNKNOWN, BY NAME (2026-11-19), and (e85) THE ONE THAT DECIDES: a hole refuses whatever lies around it;
      // else a tail waits (a depth gap waits with it: the run starts at `knownFrom` once the tail lands); else the depth.
      // ⚰️ The first withheld bar named the cause: the e85 tail lag was refused under the depth sentence of bar 0.
      let hole = -1
      let tail = -1
      let lastDepth = -1
      let older = -1
      for (let i = early; i < n - 1; i += 1) {
        if (!aligned.withheld[i]) continue
        const place = placeOf(i)
        if (place === 'hole') { hole = i; break }
        if (place === 'older') { if (older < 0) older = i; continue }
        if (place === 'tail') { if (tail < 0) tail = i } else lastDepth = i
      }
      if (hole >= 0) {
        // ⛔ A bar missing AFTER the series began and before its newest (a hole TradingView holds): a guess, not a
        // depth and not a wait, so no `knownFrom`
        return refuse(`a \`request.security\`${at(site)} cannot be read on every bar — \`${other}\` has no bar on `
          + `${String(rows[hole].t)}, after its history began, so what the request reads there is not known.${CARRIES}`)
      }
      if (tail >= 0) {
        // ⭐⭐ (e85) THE LIVE TAIL: every bar the series lacks before the newest lies after its last held bar. A wait
        // within the bound; past it, refused by name (never the depth sentence, never `knownFrom`: no cut reaches it)
        const lag = tailLagIntervals(rows, lastHeld, ctx && ctx.tf)
        const within = live && lag <= TAIL_LAG_BOUND_INTERVALS
        // ⭐⭐ (e91, coordinator ruling 2026-11-20 (2b)) — NEVER THE WHOLE PANE BLANK FOR A TAIL LAG. ⚰️ CAPTURED (production
        // e88 in session, Fred RS on RDDT 5m, 28,050 rows): /api/bars/SPX answered 0-2 bars behind and every reply WAITED,
        // so a freshly opened 5m pane stayed blank all session. The run is CUT at the first bar past the series' newest held
        // bar (`cutAt`, `runtimeColumns.js::computeRuntimeColumns`, #2135's overnight shape): every bar before it, all of
        // whose reads are known, is drawn; the bars from it are withheld BY NAME (within the bound: pending, "have not
        // arrived yet"; past it: the lag's sentence). A run that draws keeps its drawings waiting (ruling (A): never on the
        // cut bar, which TradingView never draws them on). Never a carried value: the cut bars read nothing.
        if (!_tailCutOff) {
          out.refusal = { guard: within ? REQUEST_GUARD : REQUEST_LAG_GUARD,
            message: within ? tailCutSentence([other]) : lagMessage(site, other, lastHeld, rows, live),
            cutAt: tail, series: [other], tailWait: true, tailPending: within }
          return out
        }
        if (!within) {
          out.refusal = { guard: REQUEST_LAG_GUARD, message: lagMessage(site, other, lastHeld, rows, live) }
          return out
        }
        waits.push(other)
        continue
      }
      if (older >= 0) {
        // ⭐⭐ (e90) THE OLDER BARS STILL COMING: every bar the series lacks before the newest lies before the first row
        // of a page a deeper page will extend (`pageEdgeOf`). A wait (no hole, no depth sentence, no `knownFrom`)
        olderWait = true
        continue
      }
      // ⭐⭐ (the e81 live capture, 2026-11-19) — A DEPTH GAP ONLY: every withheld bar before the newest lies BEFORE
      // the first row we hold of the series (an intraday index: our store holds ~60 days of 5m, 730 of 60m, and a
      // member's chart fills far deeper). The run need not refuse the whole chart for bars our data cannot reach: it
      // starts where every read is known (`knownFrom`, `runtimeColumns.js::computeRuntimeColumns`), under the off-listing
      // two-start proof. ⚰️ The sentence said "after its history began" for Fred RS's 5m bar 0 (2026-04-27), four
      // months before our first SPX 5m row (2026-08-26), and the cause was first misread as an extended-hours gap.
      const earlyT = rows[early] && rows[early].t
      // ⭐⭐ T4 E2 — a corporate-events read: the depth is UCT's record of the family, said in the member's words, and the
      // run starts there with its bars before it named per bar (`runtimeColumns.js::fromKnownDepth`)
      const record = Array.isArray(srcBars) ? srcBars[SERIES_EVENT_RECORD] : null
      if (record) {
        // ⭐⭐ T4 B2 — the record's own code and words: an event family's, a financial read's (T4 F1b), or a breadth
        // spelling's (`recordCode`)
        out.refusal = { guard: REQUEST_GUARD, knownFrom: lastDepth + 1,
          why: { code: recordCode(record), reason: recordBeforeSentence(record) },
          message: `${recordLabel(record)}${at(site)} cannot be read on every bar of this chart (its history reaches `
            + `${String(earlyT)}): ${recordBeforeSentence(record)}${CARRIES}` }
        return out
      }
      return refuse(`a \`request.security\`${at(site)} cannot be read on every bar — this chart's history reaches `
        + `${String(earlyT)}, and the \`${other}\` bars we hold begin at ${String(firstHeld)}, so what the request `
        + `reads before them is not known (a shorter chart history draws it).${CARRIES}`, lastDepth + 1)
    }
    if (n && aligned.withheld[n - 1]) {
      out.newestWithheld = true
      // ⭐⭐ HTF-NEWEST-NARROW — WHICH sites: the run withholds only what each one reaches (`runtimeColumns.js`)
      out.newestWithheldSites.push(s)
      for (const [c, text] of sink) {
        if (!out.codes.includes(c)) { out.codes.push(c); out.sentences.push(text) }
      }
      // a missing counterpart names no chart-clock code: say which series and which session
      if (!sink.size) {
        out.codes.push(REQUEST_GUARD)
        out.sentences.push(`\`${other}\` has no bar for ${String(rows[n - 1] && rows[n - 1].t)} yet, so what the `
          + "script reads from it on the newest bar is not known; that bar's values and drawings are withheld")
        // ⭐⭐ (e85) …and when that bar lies after the series' last held bar, it is the live tail too: the run decides
        // whether withholding it would take every drawing, and waits instead (`runtimeColumns.js`, `newestTail`)
        if (placeOf(n - 1) === 'tail') {
          const within = live && tailLagIntervals(rows, lastHeld, ctx && ctx.tf) <= TAIL_LAG_BOUND_INTERVALS
          out.newestTail.push({ site: s, series: other, within,
            message: within ? null : lagMessage(site, other, lastHeld, rows, live) })
        }
      }
    }
    supply.push({ runBars: target.chartType === 'heikinashi' ? heikinAshiRows(aligned.runBars) : aligned.runBars, index: aligned.index, ...(aligned.moments ? { moments: aligned.moments } : {}),
      ...(target.barState ? { state: stateOf(closes) } : {}) })
  }
  if (waits.length) {
    // ⭐⭐ (e85) PENDING, NOT REFUSED: nothing is supplied, and the run says which series it waits for
    out.pending = true
    out.waiting = { series: [...new Set(waits)], sentence: requestWaitingSentence(waits) }
    return out
  }
  if (olderWait) {
    // ⭐⭐ (e90) PENDING, NOT REFUSED, and unnamed: the run's own loading sentence ("…whose bars are still loading"), the
    // one a series still in flight already says (`runtimeColumns.js`), never the named wait's "newest bars"
    out.pending = true
    return out
  }
  out.supply = supply
  return out
}
